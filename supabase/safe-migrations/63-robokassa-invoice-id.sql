-- NFCMENU safe-migrations / 63-robokassa-invoice-id
-- Аддитивно: next_invoice_id на business_payment_providers + RPC allocate_robokassa_invoice_id.
-- InvId: уникальный счётчик на каждый аккаунт провайдера (строка business_payment_providers).
-- Диапазон выдачи: 1 .. 9223372036854775806 (внутри лимита Robokassa 2^63-1; запас 1 для безопасного +1).
-- Не меняет 60–62, order_payments схему, place_order, UI, online_enabled.
-- Не расходует номера в проверочном блоке.
-- Повторный запуск: IF NOT EXISTS / create or replace view|function / grant идемпотентно.

BEGIN;

do $$
begin
  if to_regclass('public.business_payment_providers') is null then
    raise exception
      'NFCMENU 63: нет public.business_payment_providers — сначала 62-business-payment-providers.sql';
  end if;

  if to_regclass('public.order_payments') is null then
    raise exception
      'NFCMENU 63: нет public.order_payments — сначала 61-order-payments.sql';
  end if;
end $$;

-- Счётчик следующего InvId (ещё не выдан). Отдельно на каждую строку аккаунта.
alter table public.business_payment_providers
  add column if not exists next_invoice_id bigint not null default 1;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.business_payment_providers'::regclass
      and conname = 'business_payment_providers_next_invoice_id_check'
  ) then
    alter table public.business_payment_providers
      add constraint business_payment_providers_next_invoice_id_check
      check (
        next_invoice_id >= 1
        and next_invoice_id <= 9223372036854775807
      );
  end if;
end $$;

-- Закрепить column grants: authenticated по-прежнему без next_invoice_id (select/update).
-- Повторный grant безопасен; новые колонки не входят в список → нет доступа у authenticated.
revoke all on table public.business_payment_providers from public, anon, authenticated;
grant all on table public.business_payment_providers to service_role;

grant select (
  id,
  business_id,
  provider,
  mode,
  merchant_login,
  is_active,
  secrets_configured,
  secrets_key_version,
  secrets_set_at,
  last_rotated_at,
  created_at,
  updated_at
) on table public.business_payment_providers to authenticated;

grant insert (
  business_id,
  provider,
  mode,
  merchant_login
) on table public.business_payment_providers to authenticated;

grant update (
  merchant_login,
  mode
) on table public.business_payment_providers to authenticated;

-- Owner view без next_invoice_id (не светим счётчик клиенту).
-- CREATE OR REPLACE: без DROP — безопаснее при повторном apply / зависимостях.
create or replace view public.business_payment_providers_owner
with (security_invoker = true)
as
select
  id,
  business_id,
  provider,
  mode,
  merchant_login,
  is_active,
  secrets_configured,
  secrets_key_version,
  secrets_set_at,
  last_rotated_at,
  created_at,
  updated_at
from public.business_payment_providers;

revoke all on table public.business_payment_providers_owner from public, anon;
grant select on table public.business_payment_providers_owner to authenticated;
grant select on table public.business_payment_providers_owner to service_role;

/**
 * Атомарно выдаёт следующий Robokassa InvId для активного аккаунта.
 *
 * Гонки: одна строка UPDATE … RETURNING сериализует конкурентов на row lock;
 * каждый вызов получает своё значение next_invoice_id до инкремента.
 *
 * Переполнение: инкремент разрешён только при next_invoice_id <= 2^63-2,
 * поэтому next_invoice_id + 1 никогда не выходит за BIGINT / check constraint.
 * Выданный Id ∈ [1, 9223372036854775806] ⊂ официального диапазона Robokassa.
 *
 * SECURITY INVOKER: писать в таблицу может вызывающий; EXECUTE только у service_role.
 */
create or replace function public.allocate_robokassa_invoice_id(
  p_provider_account_id uuid
)
returns bigint
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_issued bigint;
  v_max_next bigint := 9223372036854775807; -- 2^63 - 1 (хранить как «следующий» можно)
  v_max_incrementable bigint := 9223372036854775806; -- 2^63 - 2 (безопасный +1)
begin
  if p_provider_account_id is null then
    raise exception 'NFCMENU: не указан аккаунт платёжного провайдера';
  end if;

  update public.business_payment_providers as p
  set next_invoice_id = p.next_invoice_id + 1
  where p.id = p_provider_account_id
    and p.provider = 'robokassa'
    and p.is_active = true
    and p.next_invoice_id >= 1
    and p.next_invoice_id <= v_max_incrementable
  returning (p.next_invoice_id - 1) into v_issued;

  if v_issued is null then
    if not exists (
      select 1
      from public.business_payment_providers p
      where p.id = p_provider_account_id
        and p.provider = 'robokassa'
    ) then
      raise exception 'NFCMENU: аккаунт Robokassa не найден';
    end if;

    if exists (
      select 1
      from public.business_payment_providers p
      where p.id = p_provider_account_id
        and p.provider = 'robokassa'
        and coalesce(p.is_active, false) = false
    ) then
      raise exception 'NFCMENU: нельзя выдать InvId неактивному аккаунту Robokassa';
    end if;

    if exists (
      select 1
      from public.business_payment_providers p
      where p.id = p_provider_account_id
        and p.provider = 'robokassa'
        and p.next_invoice_id > v_max_incrementable
    ) then
      raise exception
        'NFCMENU: пространство InvId исчерпано (лимит BIGINT / Robokassa)';
    end if;

    raise exception 'NFCMENU: не удалось выделить InvId';
  end if;

  if v_issued < 1 or v_issued > v_max_next then
    raise exception 'NFCMENU: внутренний сбой диапазона InvId';
  end if;

  return v_issued;
end;
$$;

revoke all on function public.allocate_robokassa_invoice_id(uuid)
  from public, anon, authenticated;
grant execute on function public.allocate_robokassa_invoice_id(uuid)
  to service_role;

-- ПРОВЕРКА (структура / права / функция). Не вызывает allocate → номера не расходуются.
select
  '63-robokassa-invoice-id' as migration,
  exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'business_payment_providers'
      and column_name = 'next_invoice_id'
      and data_type = 'bigint'
      and is_nullable = 'NO'
  ) as next_invoice_id_column_ok,
  exists (
    select 1
    from pg_constraint
    where conrelid = 'public.business_payment_providers'::regclass
      and conname = 'business_payment_providers_next_invoice_id_check'
  ) as next_invoice_id_check_ok,
  to_regprocedure('public.allocate_robokassa_invoice_id(uuid)') is not null
    as allocate_fn_ok,
  (
    select pg_get_function_result(p.oid) = 'bigint'
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'allocate_robokassa_invoice_id'
      and p.pronargs = 1
  ) as allocate_returns_bigint_ok,
  has_function_privilege(
    'anon',
    'public.allocate_robokassa_invoice_id(uuid)',
    'execute'
  ) as anon_allocate_execute_should_be_false,
  has_function_privilege(
    'authenticated',
    'public.allocate_robokassa_invoice_id(uuid)',
    'execute'
  ) as auth_allocate_execute_should_be_false,
  has_function_privilege(
    'service_role',
    'public.allocate_robokassa_invoice_id(uuid)',
    'execute'
  ) as service_allocate_execute_ok,
  has_column_privilege(
    'authenticated',
    'public.business_payment_providers',
    'next_invoice_id',
    'select'
  ) as auth_next_invoice_select_should_be_false,
  has_column_privilege(
    'authenticated',
    'public.business_payment_providers',
    'next_invoice_id',
    'update'
  ) as auth_next_invoice_update_should_be_false,
  has_column_privilege(
    'service_role',
    'public.business_payment_providers',
    'next_invoice_id',
    'update'
  ) as service_next_invoice_update_ok,
  (
    select count(*) = 0
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'business_payment_providers_owner'
      and column_name = 'next_invoice_id'
  ) as owner_view_hides_counter_ok,
  exists (
    select 1
    from pg_indexes
    where schemaname = 'public'
      and indexname = 'order_payments_business_provider_payment_uidx'
  ) as order_payments_provider_payment_unique_still_ok;

COMMIT;
