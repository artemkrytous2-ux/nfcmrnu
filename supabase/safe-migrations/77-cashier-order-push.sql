-- NFCMENU safe-migrations / 77: Auth-кассир «КАССА» — Web Push о новых заказах
-- Аддитивно. Не применять на Production без согласования.
-- Зависит от: orders, cashier_accounts (75), assert_active_cashier_account.
-- НЕ меняет: place_guest_order_idempotent body, Telegram outbox, guest_order_push_*.
-- НЕ меняет DDL orders/order_items (только AFTER INSERT/UPDATE triggers).
--
-- Модель:
--   cashier_push_subscriptions — устройства кассиров (endpoint UNIQUE)
--   cashier_order_push_outbox — 1 job на заказ (UNIQUE order_id)
--   AFTER INSERT orders (status=new) → enqueue + kick worker
--   Пока orders.status = 'new': после успешной отправки job → pending + next_attempt_at=+30s
--   Когда status уходит из 'new' (accepted/cancelled/…): stop outbox (status=sent)
--   owner_disable_cashier → DELETE подписок кассира
--
-- Cron: worker должен опрашивать ≥ раз в 30 с (рекомендуется 15–30 с), иначе
-- фактический интервал напоминаний будет ≈ периоду Cron, не ровно 30 с.

do $$
begin
  if to_regclass('public.orders') is null then
    raise exception 'NFCMENU 77: нет public.orders — стоп';
  end if;
  if to_regclass('public.cashier_accounts') is null then
    raise exception 'NFCMENU 77: нет cashier_accounts — сначала 75';
  end if;
  if to_regprocedure('public.owner_disable_cashier(uuid)') is null then
    raise exception 'NFCMENU 77: нет owner_disable_cashier — сначала 75';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'NFCMENU 77: нет роли service_role — стоп';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1) Подписки устройств кассиров
-- ---------------------------------------------------------------------------
create table if not exists public.cashier_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  cashier_id uuid not null references public.cashier_accounts (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  endpoint text not null
    constraint cashier_push_subscriptions_endpoint_len
      check (char_length(endpoint) between 10 and 2048),
  p256dh text not null
    constraint cashier_push_subscriptions_p256dh_len
      check (char_length(p256dh) between 8 and 512),
  auth text not null
    constraint cashier_push_subscriptions_auth_len
      check (char_length(auth) between 8 and 512),
  user_agent text not null default ''
    constraint cashier_push_subscriptions_ua_len
      check (char_length(user_agent) <= 240),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  constraint cashier_push_subscriptions_endpoint_uidx unique (endpoint)
);

create index if not exists cashier_push_subscriptions_business_idx
  on public.cashier_push_subscriptions (business_id, created_at desc);

create index if not exists cashier_push_subscriptions_cashier_idx
  on public.cashier_push_subscriptions (cashier_id);

comment on table public.cashier_push_subscriptions is
  'NFCMENU 77: Web Push endpoints Auth-кассиров КАССА. Запись только service_role после assert.';

alter table public.cashier_push_subscriptions enable row level security;
revoke all on table public.cashier_push_subscriptions from public, anon, authenticated;
grant select, insert, update, delete on table public.cashier_push_subscriptions to service_role;

-- ---------------------------------------------------------------------------
-- 2) Outbox: одна job на заказ
-- ---------------------------------------------------------------------------
create table if not exists public.cashier_order_push_outbox (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  order_id uuid not null references public.orders (id) on delete cascade,
  status text not null default 'pending'
    constraint cashier_order_push_outbox_status_check
    check (status in ('pending', 'processing', 'sent', 'failed')),
  claim_token uuid,
  attempt_count integer not null default 0
    constraint cashier_order_push_outbox_attempt_check
    check (attempt_count >= 0 and attempt_count <= 50),
  next_attempt_at timestamptz not null default now(),
  processing_started_at timestamptz,
  last_error text not null default ''
    constraint cashier_order_push_outbox_error_len
      check (char_length(last_error) <= 500),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint cashier_order_push_outbox_order_uidx unique (order_id)
);

create index if not exists cashier_order_push_outbox_pending_idx
  on public.cashier_order_push_outbox (status, next_attempt_at, created_at)
  where status in ('pending', 'processing');

create index if not exists cashier_order_push_outbox_business_idx
  on public.cashier_order_push_outbox (business_id, created_at desc);

comment on table public.cashier_order_push_outbox is
  'NFCMENU 77: outbox push «новый заказ» для КАССА. UNIQUE(order_id). Reminds every ~30s while orders.status=new. Не Telegram.';

alter table public.cashier_order_push_outbox enable row level security;
revoke all on table public.cashier_order_push_outbox from public, anon, authenticated;
grant select, insert, update, delete on table public.cashier_order_push_outbox to service_role;

-- ---------------------------------------------------------------------------
-- 3) enqueue + kick
-- ---------------------------------------------------------------------------
create or replace function public.kick_cashier_order_push_worker()
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_secret text;
  v_url text;
  v_request_id bigint;
begin
  if to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') is null then
    return null;
  end if;

  begin
    select trim(ds.decrypted_secret)
      into v_secret
    from vault.decrypted_secrets ds
    where ds.name = 'kassa_order_push_cron_secret'
    limit 1;
  exception
    when undefined_table then
      return null;
    when undefined_object then
      return null;
    when others then
      return null;
  end;

  if v_secret is null or char_length(v_secret) = 0 then
    return null;
  end if;

  begin
    select trim(ds.decrypted_secret)
      into v_url
    from vault.decrypted_secrets ds
    where ds.name = 'kassa_order_push_worker_url'
    limit 1;
  exception
    when others then
      v_url := null;
  end;

  if v_url is null or char_length(v_url) = 0 then
    v_url := 'https://nfcmenu.pro/api/internal/kassa-order-push';
  end if;

  begin
    select net.http_post(
      url := v_url,
      body := '{"limit":40}'::jsonb,
      params := '{}'::jsonb,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || v_secret
      ),
      timeout_milliseconds := 15000
    )
    into v_request_id;
  exception
    when others then
      return null;
  end;

  return v_request_id;
exception
  when others then
    return null;
end;
$$;

revoke all on function public.kick_cashier_order_push_worker()
  from public, anon, authenticated;
grant execute on function public.kick_cashier_order_push_worker()
  to service_role;

comment on function public.kick_cashier_order_push_worker() is
  'NFCMENU 77: pg_net POST к /api/internal/kassa-order-push. Secret: kassa_order_push_cron_secret.';

create or replace function public.enqueue_cashier_order_push(
  p_business_id uuid,
  p_order_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_id uuid;
begin
  if p_business_id is null or p_order_id is null then
    return false;
  end if;

  insert into public.cashier_order_push_outbox (
    business_id, order_id, status, next_attempt_at, created_at, updated_at
  )
  values (
    p_business_id, p_order_id, 'pending', clock_timestamp(), clock_timestamp(), clock_timestamp()
  )
  on conflict (order_id) do nothing
  returning id into v_id;

  if to_regprocedure('public.kick_cashier_order_push_worker()') is not null then
    perform public.kick_cashier_order_push_worker();
  end if;

  return v_id is not null;
end;
$$;

revoke all on function public.enqueue_cashier_order_push(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.enqueue_cashier_order_push(uuid, uuid)
  to service_role;

comment on function public.enqueue_cashier_order_push(uuid, uuid) is
  'NFCMENU 77: атомарный enqueue outbox (UNIQUE order_id) + kick worker. true = новая job.';

-- ---------------------------------------------------------------------------
-- 4) Trigger AFTER INSERT orders (status=new only)
-- ---------------------------------------------------------------------------
create or replace function public.trg_orders_enqueue_cashier_push()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'INSERT'
     and new.business_id is not null
     and new.id is not null
     and new.status is not distinct from 'new'
  then
    perform public.enqueue_cashier_order_push(new.business_id, new.id);
  end if;
  return new;
exception
  when others then
    -- Never fail order insert because of push enqueue.
    return new;
end;
$$;

drop trigger if exists orders_enqueue_cashier_push on public.orders;
create trigger orders_enqueue_cashier_push
  after insert on public.orders
  for each row
  execute function public.trg_orders_enqueue_cashier_push();

comment on function public.trg_orders_enqueue_cashier_push() is
  'NFCMENU 77: AFTER INSERT orders → enqueue cashier push when status=new. Errors swallowed.';

-- Stop reminders as soon as order leaves status=new (accept / cancel / …).
create or replace function public.stop_cashier_order_push_for_order(p_order_id uuid)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_rows integer := 0;
begin
  if p_order_id is null then
    return 0;
  end if;

  update public.cashier_order_push_outbox q
  set
    status = 'sent',
    sent_at = coalesce(q.sent_at, v_now),
    claim_token = null,
    processing_started_at = null,
    next_attempt_at = v_now,
    last_error = left('stopped: order left status new', 500),
    updated_at = v_now
  where q.order_id = p_order_id
    and q.status in ('pending', 'processing');

  get diagnostics v_rows = row_count;
  return v_rows;
end;
$$;

revoke all on function public.stop_cashier_order_push_for_order(uuid)
  from public, anon, authenticated;
grant execute on function public.stop_cashier_order_push_for_order(uuid)
  to service_role;

create or replace function public.trg_orders_stop_cashier_push()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'UPDATE'
     and old.status is not distinct from 'new'
     and new.status is distinct from 'new'
     and new.id is not null
  then
    perform public.stop_cashier_order_push_for_order(new.id);
  end if;
  return new;
exception
  when others then
    return new;
end;
$$;

drop trigger if exists orders_stop_cashier_push on public.orders;
create trigger orders_stop_cashier_push
  after update of status on public.orders
  for each row
  execute function public.trg_orders_stop_cashier_push();

comment on function public.trg_orders_stop_cashier_push() is
  'NFCMENU 77: when orders.status leaves new → stop cashier push outbox immediately.';

-- ---------------------------------------------------------------------------
-- 5) Claim / mark cycle (stop | reschedule 30s) / mark failed
-- ---------------------------------------------------------------------------
create or replace function public.claim_cashier_order_push_jobs(
  p_limit integer default 40,
  p_processing_timeout_seconds integer default 90,
  p_max_attempts integer default 8
)
returns table (
  job_id uuid,
  claim_token uuid,
  business_id uuid,
  order_id uuid,
  attempt_count integer
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_limit integer := greatest(1, least(coalesce(p_limit, 40), 200));
  v_timeout integer := greatest(30, least(coalesce(p_processing_timeout_seconds, 90), 3600));
  v_max_attempts integer := greatest(1, least(coalesce(p_max_attempts, 8), 50));
begin
  update public.cashier_order_push_outbox q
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
    from public.cashier_order_push_outbox q
    where q.attempt_count < v_max_attempts
      and (
        (q.status = 'pending' and q.next_attempt_at <= v_now)
        or (
          q.status = 'processing'
          and coalesce(q.processing_started_at, q.updated_at)
            <= v_now - make_interval(secs => v_timeout)
        )
      )
    order by q.created_at
    limit v_limit
    for update skip locked
  ),
  touched as (
    update public.cashier_order_push_outbox q
    set
      status = 'processing',
      claim_token = gen_random_uuid(),
      processing_started_at = v_now,
      attempt_count = q.attempt_count + 1,
      updated_at = v_now
    from candidates c
    where q.id = c.id
    returning q.id, q.claim_token, q.business_id, q.order_id, q.attempt_count
  )
  select
    t.id as job_id,
    t.claim_token,
    t.business_id,
    t.order_id,
    t.attempt_count
  from touched t;
end;
$$;

revoke all on function public.claim_cashier_order_push_jobs(integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.claim_cashier_order_push_jobs(integer, integer, integer)
  to service_role;

-- Terminal stop (order left new / no recipients / finished).
create or replace function public.mark_cashier_order_push_sent(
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

  update public.cashier_order_push_outbox q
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

revoke all on function public.mark_cashier_order_push_sent(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.mark_cashier_order_push_sent(uuid, uuid)
  to service_role;

-- After a successful notify wave: reschedule while still new (attempt_count reset).
create or replace function public.mark_cashier_order_push_reschedule(
  p_job_id uuid,
  p_claim_token uuid,
  p_reschedule_seconds integer default 30
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_secs integer := greatest(5, least(coalesce(p_reschedule_seconds, 30), 3600));
  v_rows integer := 0;
begin
  if p_job_id is null or p_claim_token is null then
    return false;
  end if;

  update public.cashier_order_push_outbox q
  set
    status = 'pending',
    claim_token = null,
    processing_started_at = null,
    attempt_count = 0,
    next_attempt_at = v_now + make_interval(secs => v_secs),
    last_error = '',
    updated_at = v_now
  where q.id = p_job_id
    and q.status = 'processing'
    and q.claim_token = p_claim_token;

  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

revoke all on function public.mark_cashier_order_push_reschedule(uuid, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.mark_cashier_order_push_reschedule(uuid, uuid, integer)
  to service_role;

comment on function public.mark_cashier_order_push_reschedule(uuid, uuid, integer) is
  'NFCMENU 77: after successful push wave, re-queue same job (+N sec) while order stays new.';

create or replace function public.mark_cashier_order_push_failed(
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
  v_row public.cashier_order_push_outbox%rowtype;
  v_max_attempts integer := greatest(1, least(coalesce(p_max_attempts, 8), 50));
  v_base integer := greatest(5, least(coalesce(p_base_backoff_seconds, 30), 3600));
  v_max integer := greatest(v_base, least(coalesce(p_max_backoff_seconds, 3600), 86400));
  v_next_seconds integer;
  v_should_retry boolean;
  v_error text := left(trim(coalesce(p_error, 'error')), 500);
begin
  if p_job_id is null or p_claim_token is null then
    return jsonb_build_object('ok', false, 'reason', 'bad_args');
  end if;

  select * into v_row
  from public.cashier_order_push_outbox q
  where q.id = p_job_id
    and q.status = 'processing'
    and q.claim_token = p_claim_token
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'stale');
  end if;

  v_should_retry := coalesce(p_retryable, false)
    and v_row.attempt_count < v_max_attempts;

  if v_should_retry then
    v_next_seconds := least(
      v_max,
      v_base * (2 ^ greatest(0, least(v_row.attempt_count - 1, 8)))
    );
    update public.cashier_order_push_outbox q
    set
      status = 'pending',
      claim_token = null,
      processing_started_at = null,
      next_attempt_at = v_now + make_interval(secs => v_next_seconds),
      last_error = v_error,
      updated_at = v_now
    where q.id = v_row.id;

    return jsonb_build_object(
      'ok', true,
      'status', 'pending',
      'retry', true,
      'next_attempt_in', v_next_seconds
    );
  end if;

  update public.cashier_order_push_outbox q
  set
    status = 'failed',
    claim_token = null,
    processing_started_at = null,
    last_error = v_error,
    updated_at = v_now
  where q.id = v_row.id;

  return jsonb_build_object('ok', true, 'status', 'failed', 'retry', false);
end;
$$;

revoke all on function public.mark_cashier_order_push_failed(uuid, uuid, text, boolean, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.mark_cashier_order_push_failed(uuid, uuid, text, boolean, integer, integer, integer)
  to service_role;

-- ---------------------------------------------------------------------------
-- 6) owner_disable_cashier: same auth + DELETE push subscriptions
-- ---------------------------------------------------------------------------
create or replace function public.owner_disable_cashier(p_cashier_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_uid uuid := auth.uid();
  v_cashier public.cashier_accounts%rowtype;
  v_now timestamptz := clock_timestamp();
  v_deleted integer := 0;
begin
  if v_uid is null then
    raise exception 'NFCMENU 75: требуется аутентификация владельца';
  end if;

  if p_cashier_id is null then
    raise exception 'NFCMENU 75: не указан кассир';
  end if;

  select c.*
    into v_cashier
  from public.cashier_accounts c
  join public.businesses b on b.id = c.business_id
  where c.id = p_cashier_id
    and b.owner_id = v_uid
  for update of c;

  if not found then
    raise exception 'NFCMENU 75: кассир не найден или нет прав';
  end if;

  if not v_cashier.active then
    if to_regclass('public.cashier_push_subscriptions') is not null then
      delete from public.cashier_push_subscriptions s
      where s.cashier_id = v_cashier.id;
      get diagnostics v_deleted = row_count;
    end if;
    return jsonb_build_object(
      'ok', true,
      'cashier_id', v_cashier.id,
      'active', false,
      'already', true,
      'push_subscriptions_deleted', v_deleted
    );
  end if;

  update public.cashier_accounts
  set
    active = false,
    disabled_at = v_now
  where id = v_cashier.id;

  if to_regclass('public.cashier_push_subscriptions') is not null then
    delete from public.cashier_push_subscriptions s
    where s.cashier_id = v_cashier.id;
    get diagnostics v_deleted = row_count;
  end if;

  return jsonb_build_object(
    'ok', true,
    'cashier_id', v_cashier.id,
    'active', false,
    'disabled_at', v_now,
    'already', false,
    'push_subscriptions_deleted', v_deleted
  );
end;
$$;

comment on function public.owner_disable_cashier(uuid) is
  'NFCMENU 75+77: owner disable cashier (active=false) + delete cashier_push_subscriptions. Auth unchanged.';

-- ПРОВЕРКА
select
  '77-cashier-order-push' as migration,
  to_regclass('public.cashier_push_subscriptions') is not null as subscriptions_ok,
  to_regclass('public.cashier_order_push_outbox') is not null as outbox_ok,
  to_regprocedure('public.enqueue_cashier_order_push(uuid,uuid)') is not null as enqueue_ok,
  to_regprocedure('public.claim_cashier_order_push_jobs(integer,integer,integer)') is not null as claim_ok,
  to_regprocedure('public.kick_cashier_order_push_worker()') is not null as kick_ok,
  to_regprocedure('public.mark_cashier_order_push_reschedule(uuid,uuid,integer)') is not null
    as reschedule_ok,
  to_regprocedure('public.stop_cashier_order_push_for_order(uuid)') is not null as stop_ok,
  exists (
    select 1 from pg_trigger
    where tgname = 'orders_enqueue_cashier_push'
  ) as insert_trigger_ok,
  exists (
    select 1 from pg_trigger
    where tgname = 'orders_stop_cashier_push'
  ) as stop_trigger_ok;
