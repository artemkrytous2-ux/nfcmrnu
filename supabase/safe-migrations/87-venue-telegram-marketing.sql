-- NFCMENU safe-migrations / 87: маркетинговые рассылки через Telegram
-- ============================================================================
-- Подписка гостя на акции через /start бота заведения (+ /stop отписка).
-- Outbox Telegram к существующим business_push_campaigns (миграция 83).
-- Лимит 3/7д не меняется. Старых гостей без явного текста про акции
-- НЕ бэкфиллим — только новые /start с disclosure.
-- Не трогает orders, staff-бота, guest_order_push_*, cashier push,
-- venue_telegram_order_guests / ready_notified_at.
-- Применять вручную после 83 и 84. Не из CI. SQL не содержит секретов.

do $$
begin
  if to_regclass('public.businesses') is null then
    raise exception 'NFCMENU 87: нет public.businesses — стоп';
  end if;
  if to_regclass('public.business_push_campaigns') is null then
    raise exception 'NFCMENU 87: нет public.business_push_campaigns — сначала примените 83';
  end if;
  if to_regclass('public.business_push_campaign_deliveries') is null then
    raise exception 'NFCMENU 87: нет public.business_push_campaign_deliveries — сначала примените 83';
  end if;
  if to_regclass('public.guest_venue_push_subscriptions') is null then
    raise exception 'NFCMENU 87: нет public.guest_venue_push_subscriptions — сначала примените 83';
  end if;
  if to_regclass('public.venue_telegram_bots') is null then
    raise exception 'NFCMENU 87: нет public.venue_telegram_bots — сначала примените 84';
  end if;
  if to_regprocedure('public.set_updated_at()') is null then
    raise exception 'NFCMENU 87: нет set_updated_at() — стоп';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'NFCMENU 87: нет роли service_role — стоп';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1) Подписка гостя Telegram на акции (/start бота заведения; не факт заказа)
-- ---------------------------------------------------------------------------
create table if not exists public.guest_venue_telegram_marketing (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  telegram_user_id text not null
    constraint guest_venue_telegram_marketing_user_shape
      check (telegram_user_id ~ '^[0-9]{1,20}$'),
  subscribed_at timestamptz not null default now(),
  unsubscribed_at timestamptz null,
  blocked_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint guest_venue_telegram_marketing_unsub_order check (
    unsubscribed_at is null or unsubscribed_at >= subscribed_at
  ),
  constraint guest_venue_telegram_marketing_biz_user_uidx unique (business_id, telegram_user_id)
);

comment on table public.guest_venue_telegram_marketing is
  'NFCMENU 87: подписка на акции через /start бота заведения. Не order-guest и не Web Push. Без бэкфилла старых /start.';

create index if not exists guest_venue_telegram_marketing_active_biz_idx
  on public.guest_venue_telegram_marketing (business_id, subscribed_at desc)
  where unsubscribed_at is null and blocked_at is null;

drop trigger if exists guest_venue_telegram_marketing_set_updated_at
  on public.guest_venue_telegram_marketing;
create trigger guest_venue_telegram_marketing_set_updated_at
before update on public.guest_venue_telegram_marketing
for each row execute function public.set_updated_at();

alter table public.guest_venue_telegram_marketing enable row level security;
revoke all on table public.guest_venue_telegram_marketing
  from public, anon, authenticated;
grant select, insert, update on table public.guest_venue_telegram_marketing
  to service_role;

-- ---------------------------------------------------------------------------
-- 2) Колонки отчёта по каналам на кампании
-- ---------------------------------------------------------------------------
alter table public.business_push_campaigns
  add column if not exists push_recipients_total integer not null default 0
    constraint business_push_campaigns_push_recipients_nonneg
      check (push_recipients_total >= 0 and push_recipients_total <= 1000000);

alter table public.business_push_campaigns
  add column if not exists telegram_recipients_total integer not null default 0
    constraint business_push_campaigns_telegram_recipients_nonneg
      check (telegram_recipients_total >= 0 and telegram_recipients_total <= 1000000);

alter table public.business_push_campaigns
  add column if not exists telegram_sent_count integer not null default 0
    constraint business_push_campaigns_telegram_sent_nonneg
      check (telegram_sent_count >= 0 and telegram_sent_count <= 1000000);

alter table public.business_push_campaigns
  add column if not exists telegram_failed_count integer not null default 0
    constraint business_push_campaigns_telegram_failed_nonneg
      check (telegram_failed_count >= 0 and telegram_failed_count <= 1000000);

alter table public.business_push_campaigns
  add column if not exists telegram_gone_count integer not null default 0
    constraint business_push_campaigns_telegram_gone_nonneg
      check (telegram_gone_count >= 0 and telegram_gone_count <= 1000000);

-- ---------------------------------------------------------------------------
-- 3) Outbox Telegram-доставок (тот же campaign_id)
-- ---------------------------------------------------------------------------
create table if not exists public.business_push_campaign_telegram_deliveries (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null,
  business_id uuid not null references public.businesses (id) on delete cascade,
  telegram_user_id text not null
    constraint business_push_campaign_telegram_deliveries_user_shape
      check (telegram_user_id ~ '^[0-9]{1,20}$'),
  status text not null default 'pending'
    constraint business_push_campaign_telegram_deliveries_status_check
      check (status in ('pending', 'processing', 'sent', 'failed', 'gone')),
  claim_token uuid null,
  claim_until timestamptz null,
  attempt_count integer not null default 0
    constraint business_push_campaign_telegram_deliveries_attempt_check
      check (attempt_count >= 0 and attempt_count <= 50),
  next_attempt_at timestamptz not null default now(),
  last_error text not null default ''
    constraint business_push_campaign_telegram_deliveries_error_len
      check (char_length(last_error) <= 500),
  sent_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint business_push_campaign_telegram_deliveries_campaign_user_uidx
    unique (campaign_id, telegram_user_id),
  constraint business_push_campaign_telegram_deliveries_campaign_biz_fk
    foreign key (campaign_id, business_id)
    references public.business_push_campaigns (id, business_id)
    on delete cascade
);

comment on table public.business_push_campaign_telegram_deliveries is
  'NFCMENU 87: outbox Telegram-доставки маркетинговой кампании (общий campaign с Web Push).';

create index if not exists business_push_campaign_telegram_deliveries_pending_idx
  on public.business_push_campaign_telegram_deliveries (status, next_attempt_at, created_at)
  where status in ('pending', 'processing');

create index if not exists business_push_campaign_telegram_deliveries_campaign_idx
  on public.business_push_campaign_telegram_deliveries (campaign_id, status);

drop trigger if exists business_push_campaign_telegram_deliveries_set_updated_at
  on public.business_push_campaign_telegram_deliveries;
create trigger business_push_campaign_telegram_deliveries_set_updated_at
before update on public.business_push_campaign_telegram_deliveries
for each row execute function public.set_updated_at();

alter table public.business_push_campaign_telegram_deliveries enable row level security;
revoke all on table public.business_push_campaign_telegram_deliveries
  from public, anon, authenticated;
grant select, insert, update, delete on table public.business_push_campaign_telegram_deliveries
  to service_role;

-- ---------------------------------------------------------------------------
-- 4) Subscribe (/start) / unsubscribe (/stop) / block (bot blocked)
-- ---------------------------------------------------------------------------
create or replace function public.subscribe_guest_venue_telegram_marketing(
  p_business_id uuid,
  p_telegram_user_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_user text := nullif(trim(coalesce(p_telegram_user_id, '')), '');
  v_biz record;
  v_id uuid;
  v_now timestamptz := now();
begin
  if p_business_id is null then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'message', 'Некорректное заведение');
  end if;
  if v_user is null or v_user !~ '^[0-9]{1,20}$' then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'message', 'Некорректный гость Telegram');
  end if;

  select b.id, b.is_blocked, b.is_archived
    into v_biz
  from public.businesses b
  where b.id = p_business_id;

  if not found then
    return jsonb_build_object('ok', false, 'status', 'missing', 'message', 'Заведение не найдено');
  end if;
  if coalesce(v_biz.is_blocked, false) or coalesce(v_biz.is_archived, false) then
    return jsonb_build_object('ok', false, 'status', 'unavailable', 'message', 'Заведение недоступно');
  end if;

  insert into public.guest_venue_telegram_marketing as s (
    business_id, telegram_user_id, subscribed_at, unsubscribed_at, blocked_at, created_at, updated_at
  ) values (
    p_business_id, v_user, v_now, null, null, v_now, v_now
  )
  on conflict (business_id, telegram_user_id) do update
  set
    subscribed_at = v_now,
    unsubscribed_at = null,
    blocked_at = null,
    updated_at = v_now
  returning id into v_id;

  return jsonb_build_object('ok', true, 'subscription_id', v_id);
end;
$$;

revoke all on function public.subscribe_guest_venue_telegram_marketing(uuid, text)
  from public, anon, authenticated;
grant execute on function public.subscribe_guest_venue_telegram_marketing(uuid, text)
  to service_role;

create or replace function public.unsubscribe_guest_venue_telegram_marketing(
  p_business_id uuid,
  p_telegram_user_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_user text := nullif(trim(coalesce(p_telegram_user_id, '')), '');
  v_id uuid;
  v_now timestamptz := now();
begin
  if p_business_id is null or v_user is null or v_user !~ '^[0-9]{1,20}$' then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'message', 'Некорректный запрос');
  end if;

  update public.guest_venue_telegram_marketing s
  set unsubscribed_at = coalesce(s.unsubscribed_at, v_now), updated_at = v_now
  where s.business_id = p_business_id
    and s.telegram_user_id = v_user
    and s.unsubscribed_at is null
  returning s.id into v_id;

  if v_id is null then
    select s.id into v_id
    from public.guest_venue_telegram_marketing s
    where s.business_id = p_business_id
      and s.telegram_user_id = v_user
    limit 1;
  end if;

  -- /stop without a prior /start row is a no-op success (idempotent).
  return jsonb_build_object('ok', true, 'subscription_id', v_id);
end;
$$;

revoke all on function public.unsubscribe_guest_venue_telegram_marketing(uuid, text)
  from public, anon, authenticated;
grant execute on function public.unsubscribe_guest_venue_telegram_marketing(uuid, text)
  to service_role;

create or replace function public.block_guest_venue_telegram_marketing(
  p_business_id uuid,
  p_telegram_user_id text
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  update public.guest_venue_telegram_marketing s
  set
    blocked_at = coalesce(s.blocked_at, now()),
    unsubscribed_at = coalesce(s.unsubscribed_at, now()),
    updated_at = now()
  where s.business_id = p_business_id
    and s.telegram_user_id = trim(coalesce(p_telegram_user_id, ''));
end;
$$;

revoke all on function public.block_guest_venue_telegram_marketing(uuid, text)
  from public, anon, authenticated;
grant execute on function public.block_guest_venue_telegram_marketing(uuid, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- 5) Закрытие кампании с учётом обоих каналов
-- ---------------------------------------------------------------------------
create or replace function public.maybe_finish_business_push_campaign(
  p_campaign_id uuid,
  p_business_id uuid
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_sent integer := 0;
  v_tg_sent integer := 0;
begin
  if p_campaign_id is null or p_business_id is null then
    return;
  end if;

  if exists (
    select 1 from public.business_push_campaign_deliveries d
    where d.campaign_id = p_campaign_id and d.status in ('pending', 'processing')
  ) then
    return;
  end if;

  if exists (
    select 1 from public.business_push_campaign_telegram_deliveries d
    where d.campaign_id = p_campaign_id and d.status in ('pending', 'processing')
  ) then
    return;
  end if;

  select c.sent_count, c.telegram_sent_count
    into v_sent, v_tg_sent
  from public.business_push_campaigns c
  where c.id = p_campaign_id and c.business_id = p_business_id
  for update;

  if not found then
    return;
  end if;

  update public.business_push_campaigns c
  set
    status = case when coalesce(v_sent, 0) + coalesce(v_tg_sent, 0) > 0 then 'sent' else 'failed' end,
    finished_at = coalesce(c.finished_at, now()),
    updated_at = now()
  where c.id = p_campaign_id
    and c.business_id = p_business_id
    and c.status = 'sending';
end;
$$;

revoke all on function public.maybe_finish_business_push_campaign(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.maybe_finish_business_push_campaign(uuid, uuid)
  to service_role;

-- ---------------------------------------------------------------------------
-- 6) Квота: push + telegram активные получатели
-- ---------------------------------------------------------------------------
create or replace function public.get_business_push_campaign_quota(
  p_owner_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_business_id uuid;
  v_used integer := 0;
  v_limit integer := 3;
  v_window interval := interval '7 days';
  v_oldest timestamptz;
  v_next_at timestamptz;
  v_push_recipients integer := 0;
  v_telegram_recipients integer := 0;
begin
  if p_owner_user_id is null then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'message', 'Не указан владелец');
  end if;

  select b.id into v_business_id
  from public.businesses b
  where b.owner_id = p_owner_user_id
  limit 1;

  if v_business_id is null then
    return jsonb_build_object('ok', false, 'status', 'missing', 'message', 'Заведение не найдено');
  end if;

  select count(*)::integer, min(c.created_at)
    into v_used, v_oldest
  from public.business_push_campaigns c
  where c.business_id = v_business_id
    and c.created_at > now() - v_window;

  if v_used >= v_limit and v_oldest is not null then
    v_next_at := v_oldest + v_window;
  else
    v_next_at := null;
  end if;

  select count(*)::integer into v_push_recipients
  from public.guest_venue_push_subscriptions s
  where s.business_id = v_business_id
    and s.unsubscribed_at is null
    and s.invalid_at is null;

  select count(*)::integer into v_telegram_recipients
  from public.guest_venue_telegram_marketing s
  where s.business_id = v_business_id
    and s.unsubscribed_at is null
    and s.blocked_at is null;

  return jsonb_build_object(
    'ok', true,
    'business_id', v_business_id,
    'limit', v_limit,
    'used', v_used,
    'remaining', greatest(v_limit - v_used, 0),
    'window_days', 7,
    'next_available_at', v_next_at,
    'active_recipients', v_push_recipients + v_telegram_recipients,
    'push_recipients', v_push_recipients,
    'telegram_recipients', v_telegram_recipients
  );
end;
$$;

revoke all on function public.get_business_push_campaign_quota(uuid)
  from public, anon, authenticated;
grant execute on function public.get_business_push_campaign_quota(uuid)
  to service_role;

-- ---------------------------------------------------------------------------
-- 7) Создание кампании: оба канала, один слот квоты
-- ---------------------------------------------------------------------------
create or replace function public.create_business_push_campaign(
  p_owner_user_id uuid,
  p_body text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_body text := nullif(trim(coalesce(p_body, '')), '');
  v_idem text := nullif(trim(coalesce(p_idempotency_key, '')), '');
  v_biz record;
  v_existing record;
  v_used integer := 0;
  v_limit integer := 3;
  v_window interval := interval '7 days';
  v_oldest timestamptz;
  v_campaign_id uuid;
  v_push_recipients integer := 0;
  v_telegram_recipients integer := 0;
  v_recipients integer := 0;
  v_now timestamptz := now();
begin
  if p_owner_user_id is null then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'message', 'Не указан владелец');
  end if;
  if v_body is null or char_length(v_body) > 180 then
    return jsonb_build_object(
      'ok', false,
      'status', 'invalid',
      'message', 'Текст уведомления: от 1 до 180 символов'
    );
  end if;
  if v_idem is null or char_length(v_idem) < 8 or char_length(v_idem) > 80 then
    return jsonb_build_object(
      'ok', false,
      'status', 'invalid',
      'message', 'Требуется ключ идемпотентности (8–80 символов)'
    );
  end if;

  select b.id, b.slug, b.is_blocked, b.is_archived, b.owner_id
    into v_biz
  from public.businesses b
  where b.owner_id = p_owner_user_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'status', 'missing', 'message', 'Заведение не найдено');
  end if;
  if v_biz.owner_id is distinct from p_owner_user_id then
    return jsonb_build_object('ok', false, 'status', 'forbidden', 'message', 'Нет доступа');
  end if;
  if coalesce(v_biz.is_blocked, false) then
    return jsonb_build_object('ok', false, 'status', 'blocked', 'message', 'Заведение заблокировано');
  end if;
  if coalesce(v_biz.is_archived, false) then
    return jsonb_build_object('ok', false, 'status', 'archived', 'message', 'Заведение в архиве');
  end if;

  select c.id, c.status, c.recipients_total, c.created_at, c.body,
         c.push_recipients_total, c.telegram_recipients_total
    into v_existing
  from public.business_push_campaigns c
  where c.business_id = v_biz.id
    and c.idempotency_key = v_idem
  limit 1;

  if found then
    return jsonb_build_object(
      'ok', true,
      'already_exists', true,
      'campaign_id', v_existing.id,
      'business_id', v_biz.id,
      'status', v_existing.status,
      'recipients_total', v_existing.recipients_total,
      'push_recipients', coalesce(v_existing.push_recipients_total, 0),
      'telegram_recipients', coalesce(v_existing.telegram_recipients_total, 0),
      'created_at', v_existing.created_at,
      'body', v_existing.body
    );
  end if;

  select count(*)::integer, min(c.created_at)
    into v_used, v_oldest
  from public.business_push_campaigns c
  where c.business_id = v_biz.id
    and c.created_at > v_now - v_window;

  if v_used >= v_limit then
    return jsonb_build_object(
      'ok', false,
      'status', 'rate_limited',
      'message', 'Лимит: не больше 3 рассылок за 7 дней',
      'limit', v_limit,
      'used', v_used,
      'remaining', 0,
      'next_available_at', case when v_oldest is null then null else v_oldest + v_window end
    );
  end if;

  select count(*)::integer into v_push_recipients
  from public.guest_venue_push_subscriptions s
  where s.business_id = v_biz.id
    and s.unsubscribed_at is null
    and s.invalid_at is null;

  select count(*)::integer into v_telegram_recipients
  from public.guest_venue_telegram_marketing s
  where s.business_id = v_biz.id
    and s.unsubscribed_at is null
    and s.blocked_at is null;

  v_recipients := v_push_recipients + v_telegram_recipients;

  if v_recipients < 1 then
    return jsonb_build_object(
      'ok', false,
      'status', 'no_recipients',
      'message', 'Нет подписчиков для рассылки',
      'active_recipients', 0,
      'push_recipients', 0,
      'telegram_recipients', 0
    );
  end if;

  insert into public.business_push_campaigns (
    business_id,
    created_by_owner_id,
    body,
    status,
    recipients_total,
    push_recipients_total,
    telegram_recipients_total,
    sent_count,
    failed_count,
    gone_count,
    telegram_sent_count,
    telegram_failed_count,
    telegram_gone_count,
    idempotency_key,
    created_at,
    updated_at
  ) values (
    v_biz.id,
    p_owner_user_id,
    v_body,
    'queued',
    v_recipients,
    v_push_recipients,
    v_telegram_recipients,
    0, 0, 0,
    0, 0, 0,
    v_idem,
    v_now,
    v_now
  )
  returning id into v_campaign_id;

  if v_push_recipients > 0 then
    insert into public.business_push_campaign_deliveries (
      campaign_id, business_id, subscription_id, endpoint, status,
      attempt_count, next_attempt_at, created_at, updated_at
    )
    select
      v_campaign_id, v_biz.id, s.id, s.endpoint, 'pending',
      0, v_now, v_now, v_now
    from public.guest_venue_push_subscriptions s
    where s.business_id = v_biz.id
      and s.unsubscribed_at is null
      and s.invalid_at is null;
  end if;

  if v_telegram_recipients > 0 then
    insert into public.business_push_campaign_telegram_deliveries (
      campaign_id, business_id, telegram_user_id, status,
      attempt_count, next_attempt_at, created_at, updated_at
    )
    select
      v_campaign_id, v_biz.id, s.telegram_user_id, 'pending',
      0, v_now, v_now, v_now
    from public.guest_venue_telegram_marketing s
    where s.business_id = v_biz.id
      and s.unsubscribed_at is null
      and s.blocked_at is null;
  end if;

  select
    (select count(*) from public.business_push_campaign_deliveries d where d.campaign_id = v_campaign_id),
    (select count(*) from public.business_push_campaign_telegram_deliveries d where d.campaign_id = v_campaign_id)
    into v_push_recipients, v_telegram_recipients;

  v_recipients := v_push_recipients + v_telegram_recipients;

  if v_recipients < 1 then
    delete from public.business_push_campaigns c where c.id = v_campaign_id;
    return jsonb_build_object(
      'ok', false,
      'status', 'no_recipients',
      'message', 'Нет подписчиков для рассылки',
      'active_recipients', 0
    );
  end if;

  update public.business_push_campaigns c
  set
    recipients_total = v_recipients,
    push_recipients_total = v_push_recipients,
    telegram_recipients_total = v_telegram_recipients,
    updated_at = now()
  where c.id = v_campaign_id;

  return jsonb_build_object(
    'ok', true,
    'already_exists', false,
    'campaign_id', v_campaign_id,
    'business_id', v_biz.id,
    'status', 'queued',
    'recipients_total', v_recipients,
    'push_recipients', v_push_recipients,
    'telegram_recipients', v_telegram_recipients,
    'created_at', v_now,
    'used_after', v_used + 1,
    'remaining_after', greatest(v_limit - (v_used + 1), 0)
  );
exception
  when unique_violation then
    select c.id, c.status, c.recipients_total, c.created_at, c.body,
           c.push_recipients_total, c.telegram_recipients_total
      into v_existing
    from public.business_push_campaigns c
    where c.business_id = v_biz.id
      and c.idempotency_key = v_idem
    limit 1;
    if found then
      return jsonb_build_object(
        'ok', true,
        'already_exists', true,
        'campaign_id', v_existing.id,
        'business_id', v_biz.id,
        'status', v_existing.status,
        'recipients_total', v_existing.recipients_total,
        'push_recipients', coalesce(v_existing.push_recipients_total, 0),
        'telegram_recipients', coalesce(v_existing.telegram_recipients_total, 0),
        'created_at', v_existing.created_at,
        'body', v_existing.body
      );
    end if;
    return jsonb_build_object('ok', false, 'status', 'conflict', 'message', 'Конфликт при создании кампании');
end;
$$;

revoke all on function public.create_business_push_campaign(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.create_business_push_campaign(uuid, text, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- 8) Обновить complete/fail Web Push: finish с учётом Telegram
-- ---------------------------------------------------------------------------
create or replace function public.complete_business_push_campaign_delivery(
  p_delivery_id uuid,
  p_claim_token uuid,
  p_business_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_campaign_id uuid;
begin
  if p_delivery_id is null or p_claim_token is null or p_business_id is null then
    return false;
  end if;

  update public.business_push_campaign_deliveries d
  set
    status = 'sent',
    sent_at = now(),
    claim_token = null,
    claim_until = null,
    last_error = '',
    updated_at = now()
  where d.id = p_delivery_id
    and d.business_id = p_business_id
    and d.status = 'processing'
    and d.claim_token is not null
    and d.claim_token = p_claim_token
    and d.claim_until is not null
    and d.claim_until > now()
  returning d.campaign_id into v_campaign_id;

  if v_campaign_id is null then
    return false;
  end if;

  update public.business_push_campaigns c
  set sent_count = c.sent_count + 1, updated_at = now()
  where c.id = v_campaign_id and c.business_id = p_business_id;

  perform public.maybe_finish_business_push_campaign(v_campaign_id, p_business_id);
  return true;
end;
$$;

revoke all on function public.complete_business_push_campaign_delivery(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.complete_business_push_campaign_delivery(uuid, uuid, uuid)
  to service_role;

create or replace function public.fail_business_push_campaign_delivery(
  p_delivery_id uuid,
  p_claim_token uuid,
  p_business_id uuid,
  p_error text default '',
  p_gone boolean default false,
  p_delay_seconds integer default null
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_row public.business_push_campaign_deliveries%rowtype;
  v_delay integer;
  v_err text := left(trim(coalesce(p_error, '')), 500);
begin
  if p_delivery_id is null or p_claim_token is null or p_business_id is null then
    return false;
  end if;

  select * into v_row
  from public.business_push_campaign_deliveries d
  where d.id = p_delivery_id
    and d.business_id = p_business_id
    and d.status = 'processing'
    and d.claim_token is not null
    and d.claim_token = p_claim_token
    and d.claim_until is not null
    and d.claim_until > now()
  for update;

  if not found then
    return false;
  end if;

  if coalesce(p_gone, false) then
    update public.business_push_campaign_deliveries d
    set
      status = 'gone',
      claim_token = null,
      claim_until = null,
      last_error = v_err,
      updated_at = now()
    where d.id = v_row.id;

    perform public.invalidate_guest_venue_push_subscription(v_row.subscription_id, p_business_id);

    update public.business_push_campaigns c
    set gone_count = c.gone_count + 1, updated_at = now()
    where c.id = v_row.campaign_id and c.business_id = p_business_id;
  else
    v_delay := coalesce(
      p_delay_seconds,
      least(3600, greatest(15, (v_row.attempt_count * v_row.attempt_count * 15)))
    );

    if v_row.attempt_count >= 12 then
      update public.business_push_campaign_deliveries d
      set
        status = 'failed',
        claim_token = null,
        claim_until = null,
        last_error = v_err,
        updated_at = now()
      where d.id = v_row.id;

      update public.business_push_campaigns c
      set failed_count = c.failed_count + 1, updated_at = now()
      where c.id = v_row.campaign_id and c.business_id = p_business_id;
    else
      update public.business_push_campaign_deliveries d
      set
        status = 'pending',
        claim_token = null,
        claim_until = null,
        next_attempt_at = now() + make_interval(secs => v_delay),
        last_error = v_err,
        updated_at = now()
      where d.id = v_row.id;
    end if;
  end if;

  perform public.maybe_finish_business_push_campaign(v_row.campaign_id, p_business_id);
  return true;
end;
$$;

revoke all on function public.fail_business_push_campaign_delivery(uuid, uuid, uuid, text, boolean, integer)
  from public, anon, authenticated;
grant execute on function public.fail_business_push_campaign_delivery(uuid, uuid, uuid, text, boolean, integer)
  to service_role;

-- ---------------------------------------------------------------------------
-- 9) Claim / complete / fail Telegram-доставок
-- ---------------------------------------------------------------------------
create or replace function public.claim_business_push_campaign_telegram_deliveries(
  p_limit integer default 40,
  p_ttl_seconds integer default 60,
  p_max_attempts integer default 12
)
returns setof public.business_push_campaign_telegram_deliveries
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 40), 200));
  v_ttl integer := greatest(5, least(coalesce(p_ttl_seconds, 60), 300));
  v_max integer := greatest(1, least(coalesce(p_max_attempts, 12), 50));
begin
  return query
  with picked as (
    select d.id
    from public.business_push_campaign_telegram_deliveries d
    join public.business_push_campaigns c on c.id = d.campaign_id
    where d.status in ('pending', 'processing')
      and d.attempt_count < v_max
      and d.next_attempt_at <= now()
      and (d.claim_until is null or d.claim_until < now())
      and c.status in ('queued', 'sending')
    order by d.next_attempt_at asc, d.created_at asc
    for update of d skip locked
    limit v_limit
  ),
  updated as (
    update public.business_push_campaign_telegram_deliveries d
    set
      status = 'processing',
      claim_token = gen_random_uuid(),
      claim_until = now() + make_interval(secs => v_ttl),
      attempt_count = d.attempt_count + 1,
      updated_at = now()
    from picked p
    where d.id = p.id
    returning d.*
  ),
  bump as (
    update public.business_push_campaigns c
    set
      status = case when c.status = 'queued' then 'sending' else c.status end,
      started_at = coalesce(c.started_at, now()),
      updated_at = now()
    where c.id in (select distinct u.campaign_id from updated u)
      and c.status in ('queued', 'sending')
    returning c.id
  )
  select u.* from updated u;
end;
$$;

revoke all on function public.claim_business_push_campaign_telegram_deliveries(integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.claim_business_push_campaign_telegram_deliveries(integer, integer, integer)
  to service_role;

create or replace function public.complete_business_push_campaign_telegram_delivery(
  p_delivery_id uuid,
  p_claim_token uuid,
  p_business_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_campaign_id uuid;
begin
  if p_delivery_id is null or p_claim_token is null or p_business_id is null then
    return false;
  end if;

  update public.business_push_campaign_telegram_deliveries d
  set
    status = 'sent',
    sent_at = now(),
    claim_token = null,
    claim_until = null,
    last_error = '',
    updated_at = now()
  where d.id = p_delivery_id
    and d.business_id = p_business_id
    and d.status = 'processing'
    and d.claim_token is not null
    and d.claim_token = p_claim_token
    and d.claim_until is not null
    and d.claim_until > now()
  returning d.campaign_id into v_campaign_id;

  if v_campaign_id is null then
    return false;
  end if;

  update public.business_push_campaigns c
  set telegram_sent_count = c.telegram_sent_count + 1, updated_at = now()
  where c.id = v_campaign_id and c.business_id = p_business_id;

  perform public.maybe_finish_business_push_campaign(v_campaign_id, p_business_id);
  return true;
end;
$$;

revoke all on function public.complete_business_push_campaign_telegram_delivery(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.complete_business_push_campaign_telegram_delivery(uuid, uuid, uuid)
  to service_role;

create or replace function public.fail_business_push_campaign_telegram_delivery(
  p_delivery_id uuid,
  p_claim_token uuid,
  p_business_id uuid,
  p_error text default '',
  p_gone boolean default false,
  p_delay_seconds integer default null
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_row public.business_push_campaign_telegram_deliveries%rowtype;
  v_delay integer;
  v_err text := left(trim(coalesce(p_error, '')), 500);
begin
  if p_delivery_id is null or p_claim_token is null or p_business_id is null then
    return false;
  end if;

  select * into v_row
  from public.business_push_campaign_telegram_deliveries d
  where d.id = p_delivery_id
    and d.business_id = p_business_id
    and d.status = 'processing'
    and d.claim_token is not null
    and d.claim_token = p_claim_token
    and d.claim_until is not null
    and d.claim_until > now()
  for update;

  if not found then
    return false;
  end if;

  if coalesce(p_gone, false) then
    update public.business_push_campaign_telegram_deliveries d
    set
      status = 'gone',
      claim_token = null,
      claim_until = null,
      last_error = v_err,
      updated_at = now()
    where d.id = v_row.id;

    perform public.block_guest_venue_telegram_marketing(p_business_id, v_row.telegram_user_id);

    update public.business_push_campaigns c
    set telegram_gone_count = c.telegram_gone_count + 1, updated_at = now()
    where c.id = v_row.campaign_id and c.business_id = p_business_id;
  else
    v_delay := coalesce(
      p_delay_seconds,
      least(3600, greatest(15, (v_row.attempt_count * v_row.attempt_count * 15)))
    );

    if v_row.attempt_count >= 12 then
      update public.business_push_campaign_telegram_deliveries d
      set
        status = 'failed',
        claim_token = null,
        claim_until = null,
        last_error = v_err,
        updated_at = now()
      where d.id = v_row.id;

      update public.business_push_campaigns c
      set telegram_failed_count = c.telegram_failed_count + 1, updated_at = now()
      where c.id = v_row.campaign_id and c.business_id = p_business_id;
    else
      update public.business_push_campaign_telegram_deliveries d
      set
        status = 'pending',
        claim_token = null,
        claim_until = null,
        next_attempt_at = now() + make_interval(secs => v_delay),
        last_error = v_err,
        updated_at = now()
      where d.id = v_row.id;
    end if;
  end if;

  perform public.maybe_finish_business_push_campaign(v_row.campaign_id, p_business_id);
  return true;
end;
$$;

revoke all on function public.fail_business_push_campaign_telegram_delivery(uuid, uuid, uuid, text, boolean, integer)
  from public, anon, authenticated;
grant execute on function public.fail_business_push_campaign_telegram_delivery(uuid, uuid, uuid, text, boolean, integer)
  to service_role;

-- ---------------------------------------------------------------------------
-- ПРОВЕРКА
-- ---------------------------------------------------------------------------
select
  '87-venue-telegram-marketing' as migration,
  to_regclass('public.guest_venue_telegram_marketing') is not null as subscription_ok,
  to_regclass('public.business_push_campaign_telegram_deliveries') is not null as tg_deliveries_ok,
  to_regprocedure('public.subscribe_guest_venue_telegram_marketing(uuid,text)') is not null as subscribe_ok,
  to_regprocedure('public.unsubscribe_guest_venue_telegram_marketing(uuid,text)') is not null as unsubscribe_ok,
  to_regprocedure('public.claim_business_push_campaign_telegram_deliveries(integer,integer,integer)') is not null as claim_ok,
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'business_push_campaigns'
      and column_name = 'telegram_recipients_total'
  ) as campaign_tg_cols_ok,
  to_regclass('public.venue_telegram_order_guests') is not null as order_guests_untouched,
  to_regclass('public.guest_venue_push_subscriptions') is not null as push_subs_untouched;
