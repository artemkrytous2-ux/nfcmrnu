-- NFCMENU READ-ONLY preflight (перед 83-venue-marketing-push.sql)
-- ============================================================================
-- Ничего не создаёт и не изменяет. Запускать вручную в SQL Editor.
-- Цель: убедиться, что зависимости на месте и объекты 83 ещё не конфликтуют.
-- После применения 83: секции 5–7 проверяют M1–M3 ограничения.

-- 1) Зависимости
select
  to_regclass('public.businesses') is not null as businesses_ok,
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'businesses'
      and column_name = 'owner_id'
  ) as businesses_owner_id_ok,
  to_regprocedure('public.set_updated_at()') is not null as set_updated_at_ok,
  exists (select 1 from pg_roles where rolname = 'service_role') as service_role_ok;

-- 2) Изоляция от order-ready / kassa push (должны остаться нетронутыми)
select
  to_regclass('public.guest_order_push_subscriptions') is not null as guest_order_push_exists,
  to_regclass('public.cashier_push_subscriptions') is not null as cashier_push_exists,
  to_regclass('public.cashier_order_push_outbox') is not null as cashier_outbox_exists;

-- 3) Объекты 83 ещё не обязаны существовать (до применения — false / null)
select
  to_regclass('public.guest_venue_push_subscriptions') as guest_venue_push_subscriptions,
  to_regclass('public.business_push_campaigns') as business_push_campaigns,
  to_regclass('public.business_push_campaign_deliveries') as business_push_campaign_deliveries,
  to_regprocedure(
    'public.create_business_push_campaign(uuid,text,text)'
  ) as create_business_push_campaign,
  to_regprocedure(
    'public.get_business_push_campaign_quota(uuid)'
  ) as get_business_push_campaign_quota,
  to_regprocedure(
    'public.unsubscribe_guest_venue_push_subscription(uuid,text)'
  ) as unsubscribe_guest_venue_push,
  to_regprocedure(
    'public.invalidate_guest_venue_push_subscription(uuid,uuid)'
  ) as invalidate_guest_venue_push;

-- 4) Сводка готовности к применению 83
select
  (to_regclass('public.businesses') is not null)
  and exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'businesses'
      and column_name = 'owner_id'
  )
  and (to_regprocedure('public.set_updated_at()') is not null)
  and exists (select 1 from pg_roles where rolname = 'service_role')
  as ready_for_migration_83;

-- 5) M1 — после применения 83: idempotency_key обязателен
--    (до применения все флаги будут false / null — это нормально)
--    to_regclass безопасен, если таблицы ещё нет.
select
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'business_push_campaigns'
      and column_name = 'idempotency_key'
      and is_nullable = 'NO'
  ) as m1_idempotency_key_not_null,
  exists (
    select 1 from pg_constraint
    where conname = 'business_push_campaigns_biz_idem_uidx'
      and conrelid = to_regclass('public.business_push_campaigns')
  ) as m1_biz_idem_unique,
  exists (
    select 1 from information_schema.parameters
    where specific_schema = 'public'
      and specific_name like 'create_business_push_campaign%'
      and parameter_name = 'p_idempotency_key'
      and parameter_default is null
  ) as m1_create_idem_param_required;

-- 6) M2 — после применения 83: составные FK / unique (id, business_id)
select
  exists (
    select 1 from pg_constraint
    where conname = 'guest_venue_push_subscriptions_id_business_uidx'
      and conrelid = to_regclass('public.guest_venue_push_subscriptions')
  ) as m2_subscriptions_id_business_uidx,
  exists (
    select 1 from pg_constraint
    where conname = 'business_push_campaigns_id_business_uidx'
      and conrelid = to_regclass('public.business_push_campaigns')
  ) as m2_campaigns_id_business_uidx,
  exists (
    select 1 from pg_constraint
    where conname = 'business_push_campaign_deliveries_campaign_biz_fk'
      and conrelid = to_regclass('public.business_push_campaign_deliveries')
  ) as m2_deliveries_campaign_biz_fk,
  exists (
    select 1 from pg_constraint
    where conname = 'business_push_campaign_deliveries_sub_biz_fk'
      and conrelid = to_regclass('public.business_push_campaign_deliveries')
  ) as m2_deliveries_sub_biz_fk,
  (
    select array_agg(a.attname order by u.ord)
    from pg_constraint c
    join unnest(c.conkey) with ordinality as u(attnum, ord) on true
    join pg_attribute a
      on a.attrelid = c.conrelid and a.attnum = u.attnum
    where c.conname = 'business_push_campaign_deliveries_campaign_biz_fk'
      and c.conrelid = to_regclass('public.business_push_campaign_deliveries')
  ) as m2_campaign_fk_cols,
  (
    select array_agg(a.attname order by u.ord)
    from pg_constraint c
    join unnest(c.conkey) with ordinality as u(attnum, ord) on true
    join pg_attribute a
      on a.attrelid = c.conrelid and a.attnum = u.attnum
    where c.conname = 'business_push_campaign_deliveries_sub_biz_fk'
      and c.conrelid = to_regclass('public.business_push_campaign_deliveries')
  ) as m2_sub_fk_cols;

-- 7) M3 — после применения 83: soft-delete поля + FK NO ACTION DEFERRABLE
--    + service_role без DELETE на subscriptions (только SELECT/INSERT/UPDATE)
select
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'guest_venue_push_subscriptions'
      and column_name = 'unsubscribed_at'
  ) as m3_unsubscribed_at_col,
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'guest_venue_push_subscriptions'
      and column_name = 'invalid_at'
  ) as m3_invalid_at_col,
  exists (
    select 1 from pg_constraint
    where conname = 'business_push_campaign_deliveries_sub_biz_fk'
      and conrelid = to_regclass('public.business_push_campaign_deliveries')
      and confdeltype = 'a' -- 'a' = NO ACTION (RESTRICT не deferrable)
      and condeferrable
      and condeferred
  ) as m3_sub_fk_no_action_deferred,
  to_regprocedure(
    'public.unsubscribe_guest_venue_push_subscription(uuid,text)'
  ) is not null as m3_unsubscribe_rpc,
  to_regprocedure(
    'public.invalidate_guest_venue_push_subscription(uuid,uuid)'
  ) is not null as m3_invalidate_rpc,
  -- До apply таблицы нет → to_regclass NULL → флаги false (ожидаемо).
  -- После apply: no DELETE + есть INSERT/UPDATE.
  (
    to_regclass('public.guest_venue_push_subscriptions') is not null
    and coalesce(
      not has_table_privilege(
        'service_role',
        to_regclass('public.guest_venue_push_subscriptions'),
        'DELETE'
      ),
      false
    )
  ) as m3_service_role_no_delete,
  coalesce(
    has_table_privilege(
      'service_role',
      to_regclass('public.guest_venue_push_subscriptions'),
      'INSERT'
    ),
    false
  ) as m3_service_role_has_insert,
  coalesce(
    has_table_privilege(
      'service_role',
      to_regclass('public.guest_venue_push_subscriptions'),
      'UPDATE'
    ),
    false
  ) as m3_service_role_has_update;

-- 8) Порядок / наличиее FK-зависимости (после применения 83)
select
  cl.relname as table_name,
  c.conname,
  c.contype,
  pg_get_constraintdef(c.oid) as definition
from pg_constraint c
join pg_class cl on cl.oid = c.conrelid
join pg_namespace n on n.oid = cl.relnamespace
where n.nspname = 'public'
  and cl.relname in (
    'guest_venue_push_subscriptions',
    'business_push_campaigns',
    'business_push_campaign_deliveries'
  )
order by cl.relname, c.conname;
