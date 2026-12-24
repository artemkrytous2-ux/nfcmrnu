-- NFCMENU safe-migrations / 83: маркетинговые PUSH (venue) — схема + лимит 3/7д
-- ============================================================================
-- Отдельная система от guest order-ready (72) и cashier push (77).
-- Не изменяет guest_order_push_*, cashier_push_*, trial/subscription (81/82).
--
-- Модель:
--   guest_venue_push_subscriptions  — consent гостя на PUSH конкретного заведения
--   business_push_campaigns         — кампании владельца (лимит 3 за 7 суток;
--                                    idempotency_key обязателен)
--   business_push_campaign_deliveries — очередь доставки 1:1 подписка;
--                                    составные FK (campaign_id,business_id) и
--                                    (subscription_id,business_id); ON DELETE
--                                    NO ACTION DEFERRABLE на подписку
--                                    (soft unsub/invalid; hard delete с
--                                    deliveries — отказ)
--
-- Полномочия: business_id НИКОГДА не доверяем клиенту.
--   create/quota RPC принимают p_owner_user_id → businesses.owner_id → business_id.
-- Guest subscribe/unsubscribe (будущий API) резолвит business по slug на сервере
--   и пишет только через service_role.
--
-- Применять вручную в Supabase SQL Editor после preflight.
-- НЕ применять из CI/агента без явной команды.

do $$
begin
  if to_regclass('public.businesses') is null then
    raise exception 'NFCMENU 83: нет public.businesses — стоп';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'businesses'
      and column_name = 'owner_id'
  ) then
    raise exception 'NFCMENU 83: нет businesses.owner_id — стоп';
  end if;
  if to_regprocedure('public.set_updated_at()') is null then
    raise exception 'NFCMENU 83: нет set_updated_at() — стоп';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'NFCMENU 83: нет роли service_role — стоп';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1) Подписки гостей на маркетинг заведения
-- ---------------------------------------------------------------------------
create table if not exists public.guest_venue_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  menu_slug text not null
    constraint guest_venue_push_subscriptions_slug_len
      check (char_length(menu_slug) between 1 and 80),
  endpoint text not null
    constraint guest_venue_push_subscriptions_endpoint_len
      check (char_length(endpoint) between 10 and 2048),
  p256dh text not null
    constraint guest_venue_push_subscriptions_p256dh_len
      check (char_length(p256dh) between 8 and 512),
  auth text not null
    constraint guest_venue_push_subscriptions_auth_len
      check (char_length(auth) between 8 and 512),
  -- Явное согласие на маркетинговые PUSH этого заведения (не order-ready).
  consented_at timestamptz not null default now(),
  -- Мягкая отписка: строка сохраняется, в рассылки не попадает.
  unsubscribed_at timestamptz null,
  -- Недействительный endpoint (404/410 от push-сервиса).
  invalid_at timestamptz null,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint guest_venue_push_subscriptions_unsub_order check (
    unsubscribed_at is null or unsubscribed_at >= consented_at
  )
);

comment on table public.guest_venue_push_subscriptions is
  'NFCMENU 83: Web Push consent гостя на маркетинг конкретного заведения. Не order-ready (72).';

-- Одно устройство × заведение (активная или нет — одна строка; re-subscribe обновляет).
create unique index if not exists guest_venue_push_subscriptions_business_endpoint_uidx
  on public.guest_venue_push_subscriptions (business_id, endpoint);

-- Активные получатели кампании.
create index if not exists guest_venue_push_subscriptions_active_biz_idx
  on public.guest_venue_push_subscriptions (business_id, created_at desc)
  where unsubscribed_at is null and invalid_at is null;

create index if not exists guest_venue_push_subscriptions_endpoint_idx
  on public.guest_venue_push_subscriptions (endpoint);

-- Нужен для составного FK deliveries (subscription_id, business_id).
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'guest_venue_push_subscriptions_id_business_uidx'
      and conrelid = 'public.guest_venue_push_subscriptions'::regclass
  ) then
    alter table public.guest_venue_push_subscriptions
      add constraint guest_venue_push_subscriptions_id_business_uidx
      unique (id, business_id);
  end if;
end $$;

drop trigger if exists guest_venue_push_subscriptions_set_updated_at
  on public.guest_venue_push_subscriptions;
create trigger guest_venue_push_subscriptions_set_updated_at
before update on public.guest_venue_push_subscriptions
for each row execute function public.set_updated_at();

alter table public.guest_venue_push_subscriptions enable row level security;
revoke all on table public.guest_venue_push_subscriptions
  from public, anon, authenticated;
-- Soft-delete only (unsubscribe/invalidate). Нет прямого DELETE у service_role —
-- история deliveries + FK NO ACTION DEFERRABLE; 404/410 → invalid_at.
grant select, insert, update on table public.guest_venue_push_subscriptions
  to service_role;

-- ---------------------------------------------------------------------------
-- 2) Кампании владельца
-- ---------------------------------------------------------------------------
create table if not exists public.business_push_campaigns (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  -- Фиксация владельца на момент создания (аудит). Не источник полномочий.
  created_by_owner_id uuid null references auth.users (id) on delete set null,
  body text not null
    constraint business_push_campaigns_body_len
      check (char_length(trim(body)) between 1 and 180),
  status text not null default 'queued'
    constraint business_push_campaigns_status_check
      check (status in ('queued', 'sending', 'sent', 'failed')),
  recipients_total integer not null default 0
    constraint business_push_campaigns_recipients_nonneg
      check (recipients_total >= 0 and recipients_total <= 1000000),
  sent_count integer not null default 0
    constraint business_push_campaigns_sent_nonneg
      check (sent_count >= 0 and sent_count <= 1000000),
  failed_count integer not null default 0
    constraint business_push_campaigns_failed_nonneg
      check (failed_count >= 0 and failed_count <= 1000000),
  gone_count integer not null default 0
    constraint business_push_campaigns_gone_nonneg
      check (gone_count >= 0 and gone_count <= 1000000),
  -- Идемпотентность создания (обязательна, на заведение).
  idempotency_key text not null
    constraint business_push_campaigns_idem_len
      check (char_length(idempotency_key) between 8 and 80),
  last_error text not null default ''
    constraint business_push_campaigns_last_error_len
      check (char_length(last_error) <= 500),
  created_at timestamptz not null default now(),
  started_at timestamptz null,
  finished_at timestamptz null,
  updated_at timestamptz not null default now(),
  constraint business_push_campaigns_counts_lte_recipients check (
    sent_count + failed_count + gone_count <= recipients_total
  ),
  constraint business_push_campaigns_started_state check (
    (status = 'queued' and started_at is null)
    or (status in ('sending', 'sent', 'failed') and started_at is not null)
  ),
  constraint business_push_campaigns_finished_state check (
    (status in ('queued', 'sending') and finished_at is null)
    or (status in ('sent', 'failed') and finished_at is not null)
  ),
  constraint business_push_campaigns_biz_idem_uidx unique (business_id, idempotency_key)
);

comment on table public.business_push_campaigns is
  'NFCMENU 83: рекламные PUSH-кампании владельца. Лимит 3 за скользящие 7 суток на business_id. idempotency_key обязателен.';

-- Нужен для составного FK deliveries (campaign_id, business_id).
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'business_push_campaigns_id_business_uidx'
      and conrelid = 'public.business_push_campaigns'::regclass
  ) then
    alter table public.business_push_campaigns
      add constraint business_push_campaigns_id_business_uidx
      unique (id, business_id);
  end if;
end $$;

-- Окно лимита 3/7д: выборки по business_id + created_at.
create index if not exists business_push_campaigns_biz_created_idx
  on public.business_push_campaigns (business_id, created_at desc);

create index if not exists business_push_campaigns_status_created_idx
  on public.business_push_campaigns (status, created_at desc)
  where status in ('queued', 'sending');

drop trigger if exists business_push_campaigns_set_updated_at on public.business_push_campaigns;
create trigger business_push_campaigns_set_updated_at
before update on public.business_push_campaigns
for each row execute function public.set_updated_at();

alter table public.business_push_campaigns enable row level security;
revoke all on table public.business_push_campaigns from public, anon, authenticated;
grant select, insert, update, delete on table public.business_push_campaigns to service_role;

-- ---------------------------------------------------------------------------
-- 3) Очередь доставки (1 строка = 1 подписка кампании)
--    Составные FK: campaign и subscription обязаны принадлежать тому же business_id.
--    Подписку с доставками нельзя физически удалить (NO ACTION DEFERRABLE) —
--    только soft unsubscribe / invalid_at (404/410). DEFERRED нужен, чтобы
--    CASCADE удаления businesses успевал снять deliveries до проверки.
-- ---------------------------------------------------------------------------
create table if not exists public.business_push_campaign_deliveries (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null,
  business_id uuid not null references public.businesses (id) on delete cascade,
  subscription_id uuid not null,
  endpoint text not null
    constraint business_push_campaign_deliveries_endpoint_len
      check (char_length(endpoint) between 10 and 2048),
  status text not null default 'pending'
    constraint business_push_campaign_deliveries_status_check
      check (status in ('pending', 'processing', 'sent', 'failed', 'gone')),
  claim_token uuid null,
  claim_until timestamptz null,
  attempt_count integer not null default 0
    constraint business_push_campaign_deliveries_attempt_check
      check (attempt_count >= 0 and attempt_count <= 50),
  next_attempt_at timestamptz not null default now(),
  last_error text not null default ''
    constraint business_push_campaign_deliveries_error_len
      check (char_length(last_error) <= 500),
  sent_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint business_push_campaign_deliveries_campaign_sub_uidx
    unique (campaign_id, subscription_id),
  constraint business_push_campaign_deliveries_campaign_biz_fk
    foreign key (campaign_id, business_id)
    references public.business_push_campaigns (id, business_id)
    on delete cascade,
  constraint business_push_campaign_deliveries_sub_biz_fk
    foreign key (subscription_id, business_id)
    references public.guest_venue_push_subscriptions (id, business_id)
    on delete no action
    deferrable initially deferred
);

comment on table public.business_push_campaign_deliveries is
  'NFCMENU 83: outbox доставки маркетингового PUSH. Изолирован от guest_order_push_* и cashier outbox.';

create index if not exists business_push_campaign_deliveries_pending_idx
  on public.business_push_campaign_deliveries (status, next_attempt_at, created_at)
  where status in ('pending', 'processing');

create index if not exists business_push_campaign_deliveries_campaign_idx
  on public.business_push_campaign_deliveries (campaign_id, status);

create index if not exists business_push_campaign_deliveries_business_idx
  on public.business_push_campaign_deliveries (business_id, created_at desc);

drop trigger if exists business_push_campaign_deliveries_set_updated_at
  on public.business_push_campaign_deliveries;
create trigger business_push_campaign_deliveries_set_updated_at
before update on public.business_push_campaign_deliveries
for each row execute function public.set_updated_at();

alter table public.business_push_campaign_deliveries enable row level security;
revoke all on table public.business_push_campaign_deliveries
  from public, anon, authenticated;
grant select, insert, update, delete on table public.business_push_campaign_deliveries
  to service_role;

-- ---------------------------------------------------------------------------
-- 4) Upsert / unsubscribe подписки (service_role; business_id с сервера)
-- ---------------------------------------------------------------------------
create or replace function public.upsert_guest_venue_push_subscription(
  p_business_id uuid,
  p_menu_slug text,
  p_endpoint text,
  p_p256dh text,
  p_auth text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_slug text := nullif(trim(lower(coalesce(p_menu_slug, ''))), '');
  v_endpoint text := nullif(trim(coalesce(p_endpoint, '')), '');
  v_p256dh text := nullif(trim(coalesce(p_p256dh, '')), '');
  v_auth text := nullif(trim(coalesce(p_auth, '')), '');
  v_biz record;
  v_id uuid;
  v_now timestamptz := now();
begin
  if p_business_id is null then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'message', 'Некорректное заведение');
  end if;
  if v_slug is null or char_length(v_slug) > 80 then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'message', 'Некорректный адрес страницы');
  end if;
  if v_endpoint is null or char_length(v_endpoint) < 10 or char_length(v_endpoint) > 2048 then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'message', 'Некорректная подписка');
  end if;
  if v_p256dh is null or char_length(v_p256dh) < 8 or char_length(v_p256dh) > 512 then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'message', 'Некорректная подписка');
  end if;
  if v_auth is null or char_length(v_auth) < 8 or char_length(v_auth) > 512 then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'message', 'Некорректная подписка');
  end if;

  select b.id, b.slug, b.is_blocked, b.is_archived
    into v_biz
  from public.businesses b
  where b.id = p_business_id;

  if not found then
    return jsonb_build_object('ok', false, 'status', 'missing', 'message', 'Заведение не найдено');
  end if;
  if coalesce(v_biz.is_blocked, false) or coalesce(v_biz.is_archived, false) then
    return jsonb_build_object('ok', false, 'status', 'unavailable', 'message', 'Заведение недоступно');
  end if;
  if lower(coalesce(v_biz.slug, '')) is distinct from v_slug then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'message', 'Адрес страницы не совпадает');
  end if;

  insert into public.guest_venue_push_subscriptions as s (
    business_id, menu_slug, endpoint, p256dh, auth,
    consented_at, unsubscribed_at, invalid_at, last_seen_at, created_at, updated_at
  ) values (
    p_business_id, v_slug, v_endpoint, v_p256dh, v_auth,
    v_now, null, null, v_now, v_now, v_now
  )
  on conflict (business_id, endpoint) do update
  set
    menu_slug = excluded.menu_slug,
    p256dh = excluded.p256dh,
    auth = excluded.auth,
    consented_at = case
      when s.unsubscribed_at is not null or s.invalid_at is not null then v_now
      else s.consented_at
    end,
    unsubscribed_at = null,
    invalid_at = null,
    last_seen_at = v_now,
    updated_at = v_now
  returning s.id into v_id;

  return jsonb_build_object(
    'ok', true,
    'subscription_id', v_id,
    'business_id', p_business_id
  );
end;
$$;

revoke all on function public.upsert_guest_venue_push_subscription(uuid, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.upsert_guest_venue_push_subscription(uuid, text, text, text, text)
  to service_role;

create or replace function public.unsubscribe_guest_venue_push_subscription(
  p_business_id uuid,
  p_endpoint text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_endpoint text := nullif(trim(coalesce(p_endpoint, '')), '');
  v_id uuid;
begin
  if p_business_id is null or v_endpoint is null then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'message', 'Некорректный запрос');
  end if;

  update public.guest_venue_push_subscriptions s
  set
    unsubscribed_at = coalesce(s.unsubscribed_at, now()),
    updated_at = now()
  where s.business_id = p_business_id
    and s.endpoint = v_endpoint
    and s.unsubscribed_at is null
  returning s.id into v_id;

  if v_id is null then
    -- Уже отписан / нет строки — идемпотентный успех.
    select s.id into v_id
    from public.guest_venue_push_subscriptions s
    where s.business_id = p_business_id and s.endpoint = v_endpoint
    limit 1;
  end if;

  return jsonb_build_object(
    'ok', true,
    'subscription_id', v_id,
    'unsubscribed', true
  );
end;
$$;

revoke all on function public.unsubscribe_guest_venue_push_subscription(uuid, text)
  from public, anon, authenticated;
grant execute on function public.unsubscribe_guest_venue_push_subscription(uuid, text)
  to service_role;

-- Пометить endpoint недействительным (404/410). Изоляция по business_id + id.
create or replace function public.invalidate_guest_venue_push_subscription(
  p_subscription_id uuid,
  p_business_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_id uuid;
begin
  if p_subscription_id is null or p_business_id is null then
    return false;
  end if;

  update public.guest_venue_push_subscriptions s
  set
    invalid_at = coalesce(s.invalid_at, now()),
    updated_at = now()
  where s.id = p_subscription_id
    and s.business_id = p_business_id
  returning s.id into v_id;

  return v_id is not null;
end;
$$;

revoke all on function public.invalidate_guest_venue_push_subscription(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.invalidate_guest_venue_push_subscription(uuid, uuid)
  to service_role;

-- ---------------------------------------------------------------------------
-- 5) Квота 3/7д + создание кампании (атомарно, owner → business)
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
  v_active_recipients integer := 0;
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

  select count(*)::integer into v_active_recipients
  from public.guest_venue_push_subscriptions s
  where s.business_id = v_business_id
    and s.unsubscribed_at is null
    and s.invalid_at is null;

  return jsonb_build_object(
    'ok', true,
    'business_id', v_business_id,
    'limit', v_limit,
    'used', v_used,
    'remaining', greatest(v_limit - v_used, 0),
    'window_days', 7,
    'next_available_at', v_next_at,
    'active_recipients', v_active_recipients
  );
end;
$$;

revoke all on function public.get_business_push_campaign_quota(uuid)
  from public, anon, authenticated;
grant execute on function public.get_business_push_campaign_quota(uuid)
  to service_role;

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
  -- M1: idempotency_key обязателен (NULL / пустой / длина вне 8..80 — отказ).
  if v_idem is null or char_length(v_idem) < 8 or char_length(v_idem) > 80 then
    return jsonb_build_object(
      'ok', false,
      'status', 'invalid',
      'message', 'Требуется ключ идемпотентности (8–80 символов)'
    );
  end if;

  -- Блокировка строки заведения владельца: параллельные create не обходят лимит.
  -- business_id берём ТОЛЬКО из owner_id (клиентский business_id не принимаем).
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

  -- Повтор того же ключа в рамках business_id: вернуть существующую кампанию
  -- без расходования нового слота квоты.
  select c.id, c.status, c.recipients_total, c.created_at, c.body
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

  select count(*)::integer into v_recipients
  from public.guest_venue_push_subscriptions s
  where s.business_id = v_biz.id
    and s.unsubscribed_at is null
    and s.invalid_at is null;

  if v_recipients < 1 then
    return jsonb_build_object(
      'ok', false,
      'status', 'no_recipients',
      'message', 'Нет подписчиков для рассылки',
      'active_recipients', 0
    );
  end if;

  insert into public.business_push_campaigns (
    business_id,
    created_by_owner_id,
    body,
    status,
    recipients_total,
    sent_count,
    failed_count,
    gone_count,
    idempotency_key,
    created_at,
    updated_at
  ) values (
    v_biz.id,
    p_owner_user_id,
    v_body,
    'queued',
    v_recipients,
    0, 0, 0,
    v_idem,
    v_now,
    v_now
  )
  returning id into v_campaign_id;

  insert into public.business_push_campaign_deliveries (
    campaign_id,
    business_id,
    subscription_id,
    endpoint,
    status,
    attempt_count,
    next_attempt_at,
    created_at,
    updated_at
  )
  select
    v_campaign_id,
    v_biz.id,
    s.id,
    s.endpoint,
    'pending',
    0,
    v_now,
    v_now,
    v_now
  from public.guest_venue_push_subscriptions s
  where s.business_id = v_biz.id
    and s.unsubscribed_at is null
    and s.invalid_at is null;

  get diagnostics v_recipients = row_count;

  if v_recipients < 1 then
    delete from public.business_push_campaigns c where c.id = v_campaign_id;
    return jsonb_build_object(
      'ok', false,
      'status', 'no_recipients',
      'message', 'Нет подписчиков для рассылки',
      'active_recipients', 0
    );
  end if;

  -- Синхронизация снимка на случай гонки подписок между count и insert.
  update public.business_push_campaigns c
  set recipients_total = v_recipients, updated_at = now()
  where c.id = v_campaign_id;

  return jsonb_build_object(
    'ok', true,
    'already_exists', false,
    'campaign_id', v_campaign_id,
    'business_id', v_biz.id,
    'status', 'queued',
    'recipients_total', v_recipients,
    'created_at', v_now,
    'used_after', v_used + 1,
    'remaining_after', greatest(v_limit - (v_used + 1), 0)
  );
exception
  when unique_violation then
    -- Гонка по idempotency_key: вернуть уже созданную кампанию (слот не тратим повторно).
    select c.id, c.status, c.recipients_total, c.created_at, c.body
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
-- 6) Claim / complete / fail доставки (для будущего worker; service_role)
-- ---------------------------------------------------------------------------
create or replace function public.claim_business_push_campaign_deliveries(
  p_limit integer default 40,
  p_ttl_seconds integer default 60,
  p_max_attempts integer default 12
)
returns setof public.business_push_campaign_deliveries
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
    from public.business_push_campaign_deliveries d
    join public.business_push_campaigns c on c.id = d.campaign_id
    where d.status in ('pending', 'processing')
      and d.attempt_count < v_max
      and d.next_attempt_at <= now()
      and (
        d.claim_until is null
        or d.claim_until < now()
      )
      and c.status in ('queued', 'sending')
    order by d.next_attempt_at asc, d.created_at asc
    for update of d skip locked
    limit v_limit
  ),
  updated as (
    update public.business_push_campaign_deliveries d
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

revoke all on function public.claim_business_push_campaign_deliveries(integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.claim_business_push_campaign_deliveries(integer, integer, integer)
  to service_role;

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
  v_ok boolean := false;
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
  set
    sent_count = c.sent_count + 1,
    updated_at = now()
  where c.id = v_campaign_id
    and c.business_id = p_business_id;

  -- Закрыть кампанию, если не осталось pending/processing.
  update public.business_push_campaigns c
  set
    status = case
      when c.sent_count > 0 and c.failed_count + c.gone_count = 0 then 'sent'
      when c.sent_count = 0 then 'failed'
      else 'sent'
    end,
    finished_at = now(),
    updated_at = now()
  where c.id = v_campaign_id
    and c.business_id = p_business_id
    and c.status = 'sending'
    and not exists (
      select 1
      from public.business_push_campaign_deliveries d
      where d.campaign_id = c.id
        and d.status in ('pending', 'processing')
    );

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

  update public.business_push_campaigns c
  set
    status = case
      when c.sent_count > 0 then 'sent'
      else 'failed'
    end,
    finished_at = now(),
    updated_at = now()
  where c.id = v_row.campaign_id
    and c.business_id = p_business_id
    and c.status = 'sending'
    and not exists (
      select 1
      from public.business_push_campaign_deliveries d
      where d.campaign_id = c.id
        and d.status in ('pending', 'processing')
    );

  return true;
end;
$$;

revoke all on function public.fail_business_push_campaign_delivery(uuid, uuid, uuid, text, boolean, integer)
  from public, anon, authenticated;
grant execute on function public.fail_business_push_campaign_delivery(uuid, uuid, uuid, text, boolean, integer)
  to service_role;

-- ---------------------------------------------------------------------------
-- ПРОВЕРКА
-- ---------------------------------------------------------------------------
select
  '83-venue-marketing-push' as migration,
  to_regclass('public.guest_venue_push_subscriptions') is not null as subscriptions_ok,
  to_regclass('public.business_push_campaigns') is not null as campaigns_ok,
  to_regclass('public.business_push_campaign_deliveries') is not null as deliveries_ok,
  to_regprocedure('public.create_business_push_campaign(uuid,text,text)') is not null as create_ok,
  to_regprocedure('public.get_business_push_campaign_quota(uuid)') is not null as quota_ok,
  to_regprocedure('public.upsert_guest_venue_push_subscription(uuid,text,text,text,text)') is not null as upsert_ok,
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'business_push_campaigns'
      and column_name = 'idempotency_key'
      and is_nullable = 'NO'
  ) as idempotency_key_not_null_ok,
  exists (
    select 1 from pg_constraint
    where conname = 'business_push_campaigns_id_business_uidx'
      and conrelid = 'public.business_push_campaigns'::regclass
  ) as campaigns_id_business_uidx_ok,
  exists (
    select 1 from pg_constraint
    where conname = 'guest_venue_push_subscriptions_id_business_uidx'
      and conrelid = 'public.guest_venue_push_subscriptions'::regclass
  ) as subscriptions_id_business_uidx_ok,
  exists (
    select 1 from pg_constraint
    where conname = 'business_push_campaign_deliveries_campaign_biz_fk'
      and conrelid = 'public.business_push_campaign_deliveries'::regclass
  ) as deliveries_campaign_biz_fk_ok,
  exists (
    select 1 from pg_constraint
    where conname = 'business_push_campaign_deliveries_sub_biz_fk'
      and conrelid = 'public.business_push_campaign_deliveries'::regclass
      and confdeltype = 'a' -- NO ACTION
      and condeferrable
      and condeferred
  ) as deliveries_sub_biz_fk_deferred_ok,
  to_regclass('public.guest_order_push_subscriptions') is not null as order_ready_untouched_table,
  to_regclass('public.cashier_push_subscriptions') is not null as cashier_untouched_table;
