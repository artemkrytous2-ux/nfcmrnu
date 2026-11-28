-- NFCMENU safe-migrations / guest order idempotency + rate limit
-- Аддитивно. Не применять автоматически на Production без согласования.
-- Зависит от: public.place_order, public.orders, public.businesses.
--
-- Также закрывает прямой вызов place_order для anon/authenticated:
-- гостевые заказы только через place_guest_order_idempotent (service_role / Next API).

create table if not exists public.guest_order_requests (
  business_id uuid not null references public.businesses (id) on delete cascade,
  idempotency_key uuid not null,
  request_hash text not null
    constraint guest_order_requests_hash_length
    check (char_length(request_hash) between 32 and 128),
  order_id uuid not null references public.orders (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (business_id, idempotency_key)
);

create unique index if not exists guest_order_requests_order_id_uidx
  on public.guest_order_requests (order_id);

create index if not exists guest_order_requests_created_idx
  on public.guest_order_requests (created_at desc);

create table if not exists public.guest_order_rate_buckets (
  bucket_key text primary key
    constraint guest_order_rate_buckets_key_length
    check (char_length(bucket_key) between 8 and 128),
  window_started_at timestamptz not null,
  request_count integer not null
    constraint guest_order_rate_buckets_count_check
    check (request_count >= 0),
  updated_at timestamptz not null default now()
);

alter table public.guest_order_requests enable row level security;
alter table public.guest_order_rate_buckets enable row level security;

revoke all on table public.guest_order_requests from public, anon, authenticated;
revoke all on table public.guest_order_rate_buckets from public, anon, authenticated;

-- Единственный публичный путь гостевого заказа — Next API → service_role → idempotent RPC.
revoke all on function public.place_order(uuid, text, text, text, text, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.place_order(uuid, text, text, text, text, text, text, jsonb)
  to service_role;

create or replace function public.cleanup_guest_order_ephemera(
  p_idempotency_retention_hours integer default 48,
  p_rate_retention_hours integer default 24
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_id_hours integer := greatest(24, least(coalesce(p_idempotency_retention_hours, 48), 168));
  v_rate_hours integer := greatest(1, least(coalesce(p_rate_retention_hours, 24), 168));
begin
  -- Ключи храним дольше окна легитимного сетевого повтора (сутки+).
  delete from public.guest_order_requests
  where created_at < clock_timestamp() - make_interval(hours => v_id_hours);

  delete from public.guest_order_rate_buckets
  where updated_at < clock_timestamp() - make_interval(hours => v_rate_hours);
end;
$$;

revoke all on function public.cleanup_guest_order_ephemera(integer, integer) from public, anon, authenticated;
grant execute on function public.cleanup_guest_order_ephemera(integer, integer) to service_role;

create or replace function public.consume_guest_order_rate_limit(
  p_bucket_key text,
  p_max_requests integer default 8,
  p_window_seconds integer default 60
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_key text := left(trim(coalesce(p_bucket_key, '')), 128);
  v_max integer := greatest(1, least(coalesce(p_max_requests, 8), 100));
  v_window integer := greatest(5, least(coalesce(p_window_seconds, 60), 3600));
  v_row public.guest_order_rate_buckets%rowtype;
begin
  if char_length(v_key) < 8 then
    return false;
  end if;

  insert into public.guest_order_rate_buckets as buckets (bucket_key, window_started_at, request_count, updated_at)
  values (v_key, v_now, 0, v_now)
  on conflict (bucket_key) do nothing;

  select *
  into v_row
  from public.guest_order_rate_buckets
  where bucket_key = v_key
  for update;

  if not found then
    return false;
  end if;

  if v_row.window_started_at + make_interval(secs => v_window) <= v_now then
    update public.guest_order_rate_buckets
    set window_started_at = v_now,
        request_count = 1,
        updated_at = v_now
    where bucket_key = v_key;
    return true;
  end if;

  if v_row.request_count >= v_max then
    return false;
  end if;

  update public.guest_order_rate_buckets
  set request_count = request_count + 1,
      updated_at = v_now
  where bucket_key = v_key;

  return true;
end;
$$;

revoke all on function public.consume_guest_order_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_guest_order_rate_limit(text, integer, integer) to service_role;

create or replace function public.place_guest_order_idempotent(
  p_business_id uuid,
  p_pickup text,
  p_pickup_time text,
  p_customer_name text,
  p_customer_phone text,
  p_comment text,
  p_channel text,
  p_items jsonb,
  p_idempotency_key uuid,
  p_request_hash text,
  p_rate_bucket_key text default null,
  p_rate_max_requests integer default 8,
  p_rate_window_seconds integer default 60,
  p_venue_rate_bucket_key text default null,
  p_venue_rate_max_requests integer default 40,
  p_venue_rate_window_seconds integer default 60
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_existing public.guest_order_requests%rowtype;
  v_order_id uuid;
  v_hash text := lower(trim(coalesce(p_request_hash, '')));
  v_lock_a integer;
  v_lock_b integer;
  v_allowed boolean;
begin
  if p_idempotency_key is null then
    raise exception 'Некорректный ключ запроса';
  end if;

  if char_length(v_hash) < 32 or char_length(v_hash) > 128 or v_hash !~ '^[0-9a-f]+$' then
    raise exception 'Некорректный ключ запроса';
  end if;

  -- Сериализация параллельных запросов с одним ключом на одном заведении.
  v_lock_a := hashtext(p_business_id::text);
  v_lock_b := hashtext(p_idempotency_key::text);
  perform pg_advisory_xact_lock(v_lock_a, v_lock_b);

  select *
  into v_existing
  from public.guest_order_requests
  where business_id = p_business_id
    and idempotency_key = p_idempotency_key;

  -- Replay до rate limit: смена IP / исчерпанный лимит не мешают вернуть тот же order_id.
  if found then
    if v_existing.request_hash is distinct from v_hash then
      raise exception 'Ключ запроса уже использован для другого заказа';
    end if;
    return jsonb_build_object(
      'order_id', v_existing.order_id,
      'replay', true
    );
  end if;

  -- Rate limit только для НОВОГО создания: телефон и лимит на заведение.
  if p_rate_bucket_key is not null and char_length(trim(p_rate_bucket_key)) >= 8 then
    v_allowed := public.consume_guest_order_rate_limit(
      trim(p_rate_bucket_key),
      p_rate_max_requests,
      p_rate_window_seconds
    );
    if v_allowed is not true then
      raise exception 'Слишком много запросов';
    end if;
  end if;

  if p_venue_rate_bucket_key is not null and char_length(trim(p_venue_rate_bucket_key)) >= 8 then
    v_allowed := public.consume_guest_order_rate_limit(
      trim(p_venue_rate_bucket_key),
      p_venue_rate_max_requests,
      p_venue_rate_window_seconds
    );
    if v_allowed is not true then
      raise exception 'Слишком много запросов';
    end if;
  end if;

  -- Расчёт суммы и insert заказа — внутри place_order; при ошибке вся транзакция откатится.
  v_order_id := public.place_order(
    p_business_id,
    p_pickup,
    p_pickup_time,
    p_customer_name,
    p_customer_phone,
    p_comment,
    p_channel,
    p_items
  );

  insert into public.guest_order_requests (
    business_id,
    idempotency_key,
    request_hash,
    order_id
  )
  values (
    p_business_id,
    p_idempotency_key,
    v_hash,
    v_order_id
  );

  -- Редкая очистка устаревших записей (не чаще чем нужно для обслуживания).
  if (hashtext(p_idempotency_key::text) % 20) = 0 then
    perform public.cleanup_guest_order_ephemera(48, 24);
  end if;

  return jsonb_build_object(
    'order_id', v_order_id,
    'replay', false
  );
exception
  when unique_violation then
    -- Откат place_order этой транзакции + возврат уже зафиксированного заказа.
    select *
    into v_existing
    from public.guest_order_requests
    where business_id = p_business_id
      and idempotency_key = p_idempotency_key;

    if not found then
      raise;
    end if;

    if v_existing.request_hash is distinct from v_hash then
      raise exception 'Ключ запроса уже использован для другого заказа';
    end if;

    return jsonb_build_object(
      'order_id', v_existing.order_id,
      'replay', true
    );
end;
$$;

revoke all on function public.place_guest_order_idempotent(
  uuid, text, text, text, text, text, text, jsonb, uuid, text, text, integer, integer, text, integer, integer
) from public, anon, authenticated;
grant execute on function public.place_guest_order_idempotent(
  uuid, text, text, text, text, text, text, jsonb, uuid, text, text, integer, integer, text, integer, integer
) to service_role;

-- ПРОВЕРКА
select
  to_regclass('public.guest_order_requests') is not null as requests_ok,
  to_regclass('public.guest_order_rate_buckets') is not null as rate_ok,
  exists (
    select 1 from pg_proc
    where proname = 'place_guest_order_idempotent' and pg_function_is_visible(oid)
  ) as idempotent_fn_ok,
  exists (
    select 1 from pg_proc
    where proname = 'consume_guest_order_rate_limit' and pg_function_is_visible(oid)
  ) as rate_fn_ok,
  exists (
    select 1 from pg_proc
    where proname = 'cleanup_guest_order_ephemera' and pg_function_is_visible(oid)
  ) as cleanup_fn_ok;
