-- NFCMENU safe-migrations / ЭТАП Telegram C: reliable order notifications outbox
-- Аддитивно. Не применять автоматически на Production без согласования.
-- Зависит от:
--  - 55-guest-order-idempotency.sql (place_guest_order_idempotent)
--  - 57-business-notification-recipients.sql
--  - public.orders, public.order_items

create table if not exists public.telegram_order_notification_outbox (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  order_id uuid not null references public.orders (id) on delete cascade,
  recipient_id uuid not null references public.business_notification_recipients (id) on delete cascade,
  event_type text not null
    constraint telegram_order_notification_outbox_event_type_check
    check (event_type in ('order_created')),
  dedup_key text not null
    constraint telegram_order_notification_outbox_dedup_key_len
    check (char_length(dedup_key) between 32 and 128),
  status text not null default 'pending'
    constraint telegram_order_notification_outbox_status_check
    check (status in ('pending', 'processing', 'sent', 'failed')),
  claim_token uuid,
  attempt_count integer not null default 0
    constraint telegram_order_notification_outbox_attempt_count_check
    check (attempt_count >= 0 and attempt_count <= 50),
  next_attempt_at timestamptz not null default now(),
  processing_started_at timestamptz,
  last_error text not null default ''
    constraint telegram_order_notification_outbox_last_error_len
    check (char_length(last_error) <= 500),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists telegram_order_notification_outbox_dedup_uidx
  on public.telegram_order_notification_outbox (dedup_key);

create index if not exists telegram_order_notification_outbox_pending_idx
  on public.telegram_order_notification_outbox (status, next_attempt_at, created_at)
  where status in ('pending', 'processing');

create index if not exists telegram_order_notification_outbox_order_idx
  on public.telegram_order_notification_outbox (order_id);

create index if not exists telegram_order_notification_outbox_business_created_idx
  on public.telegram_order_notification_outbox (business_id, created_at desc);

alter table public.telegram_order_notification_outbox enable row level security;
revoke all on table public.telegram_order_notification_outbox from public, anon, authenticated;
grant select, insert, update, delete on table public.telegram_order_notification_outbox to service_role;

create or replace function public.enqueue_telegram_order_notification(
  p_business_id uuid,
  p_order_id uuid,
  p_event_type text default 'order_created'
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_event text := lower(trim(coalesce(p_event_type, '')));
  v_count integer := 0;
begin
  if p_business_id is null or p_order_id is null then
    raise exception 'Некорректные параметры enqueue';
  end if;
  if v_event <> 'order_created' then
    raise exception 'Некорректный тип события enqueue';
  end if;

  with inserted as (
    insert into public.telegram_order_notification_outbox (
      business_id, order_id, recipient_id, event_type, dedup_key,
      status, next_attempt_at, created_at, updated_at
    )
    select
      p_business_id,
      p_order_id,
      r.id,
      v_event,
      md5(p_order_id::text || ':' || r.id::text || ':' || v_event),
      'pending',
      clock_timestamp(),
      clock_timestamp(),
      clock_timestamp()
    from public.business_notification_recipients r
    where r.business_id = p_business_id
      and r.channel = 'telegram'
      and r.active
    on conflict (dedup_key) do nothing
    returning id
  )
  select count(*)::integer into v_count from inserted;

  return v_count;
end;
$$;

revoke all on function public.enqueue_telegram_order_notification(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.enqueue_telegram_order_notification(uuid, uuid, text) to service_role;

create or replace function public.claim_telegram_order_notification_jobs(
  p_limit integer default 50,
  p_processing_timeout_seconds integer default 60,
  p_max_attempts integer default 8
)
returns table (
  job_id uuid,
  claim_token uuid,
  business_id uuid,
  order_id uuid,
  recipient_id uuid,
  event_type text,
  attempt_count integer
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 500));
  v_timeout integer := greatest(30, least(coalesce(p_processing_timeout_seconds, 60), 3600));
  v_max_attempts integer := greatest(1, least(coalesce(p_max_attempts, 8), 50));
begin
  -- Протухшие задания, исчерпавшие лимит попыток, не должны зависать в processing.
  update public.telegram_order_notification_outbox q
  set
    status = 'failed',
    claim_token = null,
    processing_started_at = null,
    last_error = left('Достигнут лимит попыток', 500),
    updated_at = v_now
  where q.status in ('pending', 'processing')
    and q.attempt_count >= v_max_attempts
    and (
      q.status = 'pending'
      or q.processing_started_at is null
      or q.processing_started_at <= v_now - make_interval(secs => v_timeout)
    );

  return query
  with candidates as (
    select q.id
    from public.telegram_order_notification_outbox q
    where q.attempt_count < v_max_attempts
      and (
        (q.status = 'pending' and q.next_attempt_at <= v_now)
        or (q.status = 'processing' and coalesce(q.processing_started_at, q.updated_at) <= v_now - make_interval(secs => v_timeout))
      )
    order by q.created_at
    limit v_limit
    for update skip locked
  ),
  touched as (
    update public.telegram_order_notification_outbox q
    set
      status = 'processing',
      claim_token = gen_random_uuid(),
      processing_started_at = v_now,
      attempt_count = q.attempt_count + 1,
      updated_at = v_now
    from candidates c
    where q.id = c.id
    returning q.id, q.claim_token, q.business_id, q.order_id, q.recipient_id, q.event_type, q.attempt_count
  )
  select
    t.id as job_id,
    t.claim_token,
    t.business_id,
    t.order_id,
    t.recipient_id,
    t.event_type,
    t.attempt_count
  from touched t;
end;
$$;

revoke all on function public.claim_telegram_order_notification_jobs(integer, integer, integer) from public, anon, authenticated;
grant execute on function public.claim_telegram_order_notification_jobs(integer, integer, integer) to service_role;

create or replace function public.touch_telegram_order_notification_claim(
  p_job_id uuid,
  p_claim_token uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_rows integer := 0;
begin
  if p_job_id is null or p_claim_token is null then
    return false;
  end if;

  update public.telegram_order_notification_outbox q
  set
    processing_started_at = v_now,
    updated_at = v_now
  where q.id = p_job_id
    and q.status = 'processing'
    and q.claim_token = p_claim_token;

  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

revoke all on function public.touch_telegram_order_notification_claim(uuid, uuid) from public, anon, authenticated;
grant execute on function public.touch_telegram_order_notification_claim(uuid, uuid) to service_role;

create or replace function public.mark_telegram_order_notification_sent(
  p_job_id uuid,
  p_claim_token uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_rows integer := 0;
begin
  if p_job_id is null or p_claim_token is null then
    return false;
  end if;

  update public.telegram_order_notification_outbox q
  set
    status = 'sent',
    sent_at = v_now,
    claim_token = null,
    processing_started_at = null,
    last_error = '',
    updated_at = v_now
  where q.id = p_job_id
    and q.status = 'processing'
    and q.claim_token = p_claim_token;

  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

revoke all on function public.mark_telegram_order_notification_sent(uuid, uuid) from public, anon, authenticated;
grant execute on function public.mark_telegram_order_notification_sent(uuid, uuid) to service_role;

create or replace function public.mark_telegram_order_notification_failed(
  p_job_id uuid,
  p_claim_token uuid,
  p_error text,
  p_retryable boolean,
  p_max_attempts integer default 8,
  p_base_backoff_seconds integer default 30,
  p_max_backoff_seconds integer default 3600
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_row public.telegram_order_notification_outbox%rowtype;
  v_max_attempts integer := greatest(1, least(coalesce(p_max_attempts, 8), 50));
  v_base integer := greatest(5, least(coalesce(p_base_backoff_seconds, 30), 3600));
  v_max integer := greatest(v_base, least(coalesce(p_max_backoff_seconds, 3600), 86400));
  v_next_seconds integer;
  v_should_retry boolean;
  v_error text := left(trim(coalesce(p_error, 'Неизвестная ошибка')), 500);
begin
  if p_job_id is null or p_claim_token is null then
    return jsonb_build_object('ok', false, 'status', 'stale');
  end if;

  select *
  into v_row
  from public.telegram_order_notification_outbox q
  where q.id = p_job_id
    and q.status = 'processing'
    and q.claim_token = p_claim_token
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'status', 'stale');
  end if;

  v_should_retry := coalesce(p_retryable, false) and v_row.attempt_count < v_max_attempts;
  if v_should_retry then
    v_next_seconds := least(v_max, (v_base::numeric * power(2::numeric, greatest(v_row.attempt_count - 1, 0)))::integer);
    update public.telegram_order_notification_outbox
    set
      status = 'pending',
      next_attempt_at = v_now + make_interval(secs => v_next_seconds),
      claim_token = null,
      processing_started_at = null,
      last_error = v_error,
      updated_at = v_now
    where id = v_row.id;

    return jsonb_build_object(
      'ok', true,
      'status', 'pending',
      'retry_in_seconds', v_next_seconds
    );
  end if;

  update public.telegram_order_notification_outbox
  set
    status = 'failed',
    claim_token = null,
    processing_started_at = null,
    last_error = v_error,
    updated_at = v_now
  where id = v_row.id;

  return jsonb_build_object('ok', true, 'status', 'failed');
end;
$$;

revoke all on function public.mark_telegram_order_notification_failed(uuid, uuid, text, boolean, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.mark_telegram_order_notification_failed(uuid, uuid, text, boolean, integer, integer, integer) to service_role;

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

  -- Атомарный enqueue Telegram-уведомлений в той же транзакции.
  perform public.enqueue_telegram_order_notification(p_business_id, v_order_id, 'order_created');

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
  to_regclass('public.telegram_order_notification_outbox') is not null as outbox_ok,
  exists (
    select 1 from pg_proc
    where proname = 'enqueue_telegram_order_notification' and pg_function_is_visible(oid)
  ) as enqueue_fn_ok,
  exists (
    select 1 from pg_proc
    where proname = 'claim_telegram_order_notification_jobs' and pg_function_is_visible(oid)
  ) as claim_fn_ok,
  exists (
    select 1 from pg_proc
    where proname = 'touch_telegram_order_notification_claim' and pg_function_is_visible(oid)
  ) as touch_fn_ok,
  exists (
    select 1 from pg_proc
    where proname = 'mark_telegram_order_notification_sent' and pg_function_is_visible(oid)
  ) as mark_sent_fn_ok,
  exists (
    select 1 from pg_proc
    where proname = 'mark_telegram_order_notification_failed' and pg_function_is_visible(oid)
  ) as mark_failed_fn_ok;
