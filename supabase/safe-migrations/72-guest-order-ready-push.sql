-- NFCMENU safe-migrations / 72: guest Web Push when order becomes ready (done)
-- Итоговая схема (миграция ещё не применялась в prod — правим целиком).
--
-- Модель:
--  - несколько подписок на один заказ (устройства);
--  - UNIQUE(endpoint) — повтор с того же endpoint обновляет запись;
--  - ready_notified_at — успех только после send на это устройство;
--  - deliver_claim_* — lease (FOR UPDATE SKIP LOCKED);
--  - deliver_attempt_count / next_deliver_at — backoff для cron-retry.
--
-- Worker: POST /api/internal/guest-order-ready-push (cron secret).
-- Не меняет orders.status, оплату, Telegram outbox / cashier RPC.
-- Применять вручную в Supabase SQL Editor после ревью.
--
-- Зависит от: guest_order_requests (55), orders, businesses.

do $$
begin
  if to_regclass('public.orders') is null then
    raise exception 'NFCMENU 72: нет public.orders';
  end if;
  if to_regclass('public.guest_order_requests') is null then
    raise exception 'NFCMENU 72: нет public.guest_order_requests — сначала 55';
  end if;
end $$;

-- На случай черновика старой схемы 72 в тестовой БД.
drop function if exists public.claim_guest_order_push_delivery(uuid, uuid, integer);
drop function if exists public.claim_guest_order_push_delivery(uuid, uuid, integer, integer);
drop function if exists public.complete_guest_order_push_delivery(uuid, uuid);
drop function if exists public.fail_guest_order_push_delivery(uuid, uuid, integer, text);
drop function if exists public.delete_guest_order_push_if_claimed(uuid, uuid);
drop function if exists public.list_due_guest_order_ready_push(integer, integer);
drop table if exists public.guest_order_ready_push_sent;
drop table if exists public.guest_order_push_subscriptions;

create table public.guest_order_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  order_id uuid not null references public.orders (id) on delete cascade,
  menu_slug text not null
    constraint guest_order_push_subscriptions_slug_len
      check (char_length(menu_slug) between 1 and 80),
  endpoint text not null
    constraint guest_order_push_subscriptions_endpoint_len
      check (char_length(endpoint) between 10 and 2048),
  p256dh text not null
    constraint guest_order_push_subscriptions_p256dh_len
      check (char_length(p256dh) between 8 and 512),
  auth text not null
    constraint guest_order_push_subscriptions_auth_len
      check (char_length(auth) between 8 and 512),
  -- NULL = ещё не доставлено; timestamp = успешная доставка ready-push.
  ready_notified_at timestamptz null,
  -- Короткий lease на время send (анти-гонка); не означает «отправлено».
  deliver_claim_token uuid null,
  deliver_claim_until timestamptz null,
  -- Планирование повторных попыток (cron). Не логировать PII в last_deliver_error.
  deliver_attempt_count integer not null default 0
    constraint guest_order_push_subscriptions_attempt_nonneg
      check (deliver_attempt_count >= 0 and deliver_attempt_count <= 100),
  next_deliver_at timestamptz not null default now(),
  last_deliver_error text not null default ''
    constraint guest_order_push_subscriptions_last_error_len
      check (char_length(last_deliver_error) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint guest_order_push_subscriptions_endpoint_uidx unique (endpoint)
);

create index if not exists guest_order_push_subscriptions_order_idx
  on public.guest_order_push_subscriptions (order_id);

create index if not exists guest_order_push_subscriptions_order_pending_idx
  on public.guest_order_push_subscriptions (order_id)
  where ready_notified_at is null;

-- Due retries for cron worker.
create index if not exists guest_order_push_subscriptions_due_idx
  on public.guest_order_push_subscriptions (next_deliver_at, created_at)
  where ready_notified_at is null;

create index if not exists guest_order_push_subscriptions_business_idx
  on public.guest_order_push_subscriptions (business_id, created_at desc);

comment on table public.guest_order_push_subscriptions is
  'NFCMENU 72: Web Push per device/order; ready_notified_at after successful send; next_deliver_at for cron retry.';

comment on column public.guest_order_push_subscriptions.ready_notified_at is
  'Set only after successful Web Push delivery. NULL allows retry / late device.';

comment on column public.guest_order_push_subscriptions.next_deliver_at is
  'Earliest time cron/event may claim this row for another send attempt.';

alter table public.guest_order_push_subscriptions enable row level security;

revoke all on table public.guest_order_push_subscriptions from public, anon, authenticated;

grant select, insert, update, delete on table public.guest_order_push_subscriptions to service_role;

-- Атомарный lease: только undelivered + due + under max attempts + free/expired claim.
create or replace function public.claim_guest_order_push_delivery(
  p_subscription_id uuid,
  p_claim_token uuid,
  p_ttl_seconds integer default 60,
  p_max_attempts integer default 12
)
returns public.guest_order_push_subscriptions
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_row public.guest_order_push_subscriptions%rowtype;
  v_ttl integer := greatest(5, least(coalesce(p_ttl_seconds, 60), 300));
  v_max integer := greatest(1, least(coalesce(p_max_attempts, 12), 100));
begin
  if p_subscription_id is null or p_claim_token is null then
    return null;
  end if;

  select *
    into v_row
  from public.guest_order_push_subscriptions s
  where s.id = p_subscription_id
    and s.ready_notified_at is null
    and s.deliver_attempt_count < v_max
    and s.next_deliver_at <= now()
    and (
      s.deliver_claim_until is null
      or s.deliver_claim_until < now()
    )
  for update skip locked;

  if not found then
    return null;
  end if;

  update public.guest_order_push_subscriptions s
  set
    deliver_claim_token = p_claim_token,
    deliver_claim_until = now() + make_interval(secs => v_ttl),
    updated_at = now()
  where s.id = v_row.id
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.claim_guest_order_push_delivery(uuid, uuid, integer, integer)
  from public, anon, authenticated;
grant execute on function public.claim_guest_order_push_delivery(uuid, uuid, integer, integer)
  to service_role;

-- Успех: свой token + действующий lease (until > now). Истёкший lease = stale.
create or replace function public.complete_guest_order_push_delivery(
  p_subscription_id uuid,
  p_claim_token uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_id uuid;
begin
  if p_subscription_id is null or p_claim_token is null then
    return false;
  end if;

  update public.guest_order_push_subscriptions s
  set
    ready_notified_at = now(),
    deliver_claim_token = null,
    deliver_claim_until = null,
    last_deliver_error = '',
    updated_at = now()
  where s.id = p_subscription_id
    and s.ready_notified_at is null
    and s.deliver_claim_token is not null
    and s.deliver_claim_token = p_claim_token
    and s.deliver_claim_until is not null
    and s.deliver_claim_until > now()
  returning s.id into v_id;

  return v_id is not null;
end;
$$;

revoke all on function public.complete_guest_order_push_delivery(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.complete_guest_order_push_delivery(uuid, uuid)
  to service_role;

-- Временный сбой: release lease + backoff, только если token всё ещё наш.
-- p_delay_seconds NULL → авто backoff от нового attempt_count; иначе явная задержка.
create or replace function public.fail_guest_order_push_delivery(
  p_subscription_id uuid,
  p_claim_token uuid,
  p_delay_seconds integer default null,
  p_error_code text default ''
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_id uuid;
  v_attempts integer;
  v_delay integer;
  v_err text := left(coalesce(nullif(trim(p_error_code), ''), 'error'), 80);
begin
  if p_subscription_id is null or p_claim_token is null then
    return false;
  end if;

  select s.deliver_attempt_count
    into v_attempts
  from public.guest_order_push_subscriptions s
  where s.id = p_subscription_id
    and s.ready_notified_at is null
    and s.deliver_claim_token is not null
    and s.deliver_claim_token = p_claim_token
    and s.deliver_claim_until is not null
    and s.deliver_claim_until > now()
  for update;

  if not found then
    return false;
  end if;

  v_attempts := least(coalesce(v_attempts, 0) + 1, 100);

  if p_delay_seconds is null then
    v_delay := least((30 * power(2, least(greatest(v_attempts - 1, 0), 7)))::integer, 3600);
  else
    v_delay := greatest(5, least(p_delay_seconds, 3600));
  end if;

  update public.guest_order_push_subscriptions s
  set
    deliver_claim_token = null,
    deliver_claim_until = null,
    deliver_attempt_count = v_attempts,
    next_deliver_at = now() + make_interval(secs => v_delay),
    last_deliver_error = v_err,
    updated_at = now()
  where s.id = p_subscription_id
    and s.ready_notified_at is null
    and s.deliver_claim_token is not null
    and s.deliver_claim_token = p_claim_token
    and s.deliver_claim_until is not null
    and s.deliver_claim_until > now()
  returning s.id into v_id;

  return v_id is not null;
end;
$$;

revoke all on function public.fail_guest_order_push_delivery(uuid, uuid, integer, text)
  from public, anon, authenticated;
grant execute on function public.fail_guest_order_push_delivery(uuid, uuid, integer, text)
  to service_role;

-- 404/410: удалить только под своим действующим claim.
create or replace function public.delete_guest_order_push_if_claimed(
  p_subscription_id uuid,
  p_claim_token uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_id uuid;
begin
  if p_subscription_id is null or p_claim_token is null then
    return false;
  end if;

  delete from public.guest_order_push_subscriptions s
  where s.id = p_subscription_id
    and s.deliver_claim_token is not null
    and s.deliver_claim_token = p_claim_token
    and s.deliver_claim_until is not null
    and s.deliver_claim_until > now()
  returning s.id into v_id;

  return v_id is not null;
end;
$$;

revoke all on function public.delete_guest_order_push_if_claimed(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.delete_guest_order_push_if_claimed(uuid, uuid)
  to service_role;

-- Список due subscription id для cron (order must be done).
create or replace function public.list_due_guest_order_ready_push(
  p_limit integer default 40,
  p_max_attempts integer default 12
)
returns table (subscription_id uuid, order_id uuid)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 40), 100));
  v_max integer := greatest(1, least(coalesce(p_max_attempts, 12), 100));
begin
  return query
  select s.id, s.order_id
  from public.guest_order_push_subscriptions s
  inner join public.orders o
    on o.id = s.order_id
  where s.ready_notified_at is null
    and s.deliver_attempt_count < v_max
    and s.next_deliver_at <= now()
    and (
      s.deliver_claim_until is null
      or s.deliver_claim_until < now()
    )
    and o.status = 'done'
  order by s.next_deliver_at asc, s.created_at asc
  limit v_limit;
end;
$$;

revoke all on function public.list_due_guest_order_ready_push(integer, integer)
  from public, anon, authenticated;
grant execute on function public.list_due_guest_order_ready_push(integer, integer)
  to service_role;

select
  '72-guest-order-ready-push' as migration,
  to_regclass('public.guest_order_push_subscriptions') is not null as subscriptions_ok,
  to_regclass('public.guest_order_ready_push_sent') is null as old_dedup_table_absent,
  to_regprocedure('public.claim_guest_order_push_delivery(uuid,uuid,integer,integer)') is not null as claim_rpc_ok,
  to_regprocedure('public.complete_guest_order_push_delivery(uuid,uuid)') is not null as complete_rpc_ok,
  to_regprocedure('public.fail_guest_order_push_delivery(uuid,uuid,integer,text)') is not null as fail_rpc_ok,
  to_regprocedure('public.delete_guest_order_push_if_claimed(uuid,uuid)') is not null as delete_claimed_ok,
  to_regprocedure('public.list_due_guest_order_ready_push(integer,integer)') is not null as list_due_ok;
