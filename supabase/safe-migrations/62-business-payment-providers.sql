-- NFCMENU safe-migrations / 62-business-payment-providers
-- Аддитивно: business_payment_providers + owner view + nullable order_payments.provider_account_id.
-- Секреты: только ciphertext-поля (шифрование на сервере NFCMENU, ключ не в БД).
-- Не меняет place_order, Telegram outbox, business_payment_settings, schema.sql.
-- Не включает Robokassa API / UI / реальные платежи.
-- Повторный запуск: IF NOT EXISTS / drop policy|trigger|view if exists.

BEGIN;

do $$
begin
  if to_regclass('public.businesses') is null then
    raise exception 'NFCMENU 62: нет public.businesses — стоп';
  end if;

  if to_regclass('public.order_payments') is null then
    raise exception 'NFCMENU 62: нет public.order_payments — сначала 61-order-payments.sql';
  end if;

  if not exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    join pg_type t on t.oid = p.prorettype
    where n.nspname = 'public'
      and p.proname = 'current_business_id'
      and p.pronargs = 0
      and t.typname = 'uuid'
  ) then
    raise exception
      'NFCMENU 62: нужна public.current_business_id() без аргументов, returns uuid — стоп';
  end if;
end $$;

create table if not exists public.business_payment_providers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  provider text not null
    constraint business_payment_providers_provider_check
    check (provider in ('robokassa', 'yookassa')),
  mode text not null default 'test'
    constraint business_payment_providers_mode_check
    check (mode in ('test', 'live')),
  merchant_login text not null default ''
    constraint business_payment_providers_merchant_login_length
    check (char_length(merchant_login) <= 120),
  -- Ciphertext ONLY (AES-GCM на сервере). Plaintext Password1/Password2 в БД не хранить.
  password1_ciphertext text not null default ''
    constraint business_payment_providers_password1_ciphertext_length
    check (char_length(password1_ciphertext) <= 4000),
  password2_ciphertext text not null default ''
    constraint business_payment_providers_password2_ciphertext_length
    check (char_length(password2_ciphertext) <= 4000),
  secrets_key_version integer not null default 1
    constraint business_payment_providers_secrets_key_version_check
    check (secrets_key_version >= 1),
  secrets_fingerprint text not null default ''
    constraint business_payment_providers_secrets_fingerprint_length
    check (char_length(secrets_fingerprint) <= 128),
  -- Считается триггером; owner SELECT ok, UPDATE этого флага owner не выдаём.
  secrets_configured boolean not null default false,
  secrets_set_at timestamptz,
  is_active boolean not null default false,
  last_rotated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint business_payment_providers_business_provider_key
    unique (business_id, provider),
  constraint business_payment_providers_active_requires_secrets
    check (
      is_active = false
      or (
        btrim(merchant_login) <> ''
        and password1_ciphertext <> ''
        and password2_ciphertext <> ''
        and secrets_fingerprint <> ''
        and secrets_configured = true
      )
    )
);

-- На случай повторного apply к уже созданной таблице без колонки
alter table public.business_payment_providers
  add column if not exists secrets_configured boolean not null default false;

create index if not exists business_payment_providers_business_idx
  on public.business_payment_providers (business_id);

-- Серверный расчёт secrets_configured; клиент не задаёт флаг вручную.
create or replace function public.business_payment_providers_sync_secrets_configured()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  new.secrets_configured :=
    new.password1_ciphertext <> ''
    and new.password2_ciphertext <> ''
    and new.secrets_fingerprint <> '';
  return new;
end;
$$;

drop trigger if exists business_payment_providers_sync_secrets_configured
  on public.business_payment_providers;
create trigger business_payment_providers_sync_secrets_configured
before insert or update of password1_ciphertext, password2_ciphertext, secrets_fingerprint
on public.business_payment_providers
for each row
execute function public.business_payment_providers_sync_secrets_configured();

-- Запрет authenticated менять secrets_configured / включать is_active
create or replace function public.business_payment_providers_lock_owner_flags()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  v_role text := coalesce(auth.jwt() ->> 'role', '');
begin
  -- service_role / миграции без JWT — полный контроль флагов
  if v_role = 'service_role' or auth.uid() is null then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.is_active := false;
    -- secrets_configured всё равно пересчитает sync-триггер; не доверяем клиенту
    return new;
  end if;

  if new.secrets_configured is distinct from old.secrets_configured then
    raise exception 'NFCMENU: secrets_configured меняет только сервер';
  end if;

  if new.is_active is distinct from old.is_active and new.is_active = true then
    raise exception 'NFCMENU: активацию платёжного аккаунта выполняет только сервер';
  end if;

  -- Пока аккаунт активен — merchant_login/mode только после deactivate
  if old.is_active = true
     and (
       new.merchant_login is distinct from old.merchant_login
       or new.mode is distinct from old.mode
     ) then
    raise exception
      'NFCMENU: нельзя менять merchant_login или mode у активного аккаунта. Сначала отключите платёжный аккаунт.';
  end if;

  return new;
end;
$$;

drop trigger if exists business_payment_providers_lock_owner_flags
  on public.business_payment_providers;
create trigger business_payment_providers_lock_owner_flags
before insert or update on public.business_payment_providers
for each row
execute function public.business_payment_providers_lock_owner_flags();

do $$
begin
  if exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'set_updated_at'
  ) then
    drop trigger if exists business_payment_providers_set_updated_at
      on public.business_payment_providers;
    create trigger business_payment_providers_set_updated_at
      before update on public.business_payment_providers
      for each row
      execute function public.set_updated_at();
  end if;
end $$;

alter table public.business_payment_providers enable row level security;

drop policy if exists "Owner reads own payment providers"
  on public.business_payment_providers;
create policy "Owner reads own payment providers"
on public.business_payment_providers for select
to authenticated
using (business_id = public.current_business_id());

drop policy if exists "Owner inserts own payment providers"
  on public.business_payment_providers;
create policy "Owner inserts own payment providers"
on public.business_payment_providers for insert
to authenticated
with check (business_id = public.current_business_id());

drop policy if exists "Owner updates own payment providers"
  on public.business_payment_providers;
create policy "Owner updates own payment providers"
on public.business_payment_providers for update
to authenticated
using (business_id = public.current_business_id())
with check (business_id = public.current_business_id());

-- Table-level: authenticated без SELECT/UPDATE *.
-- Секреты — только service_role; метаданные — column grants ниже.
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

revoke all on function public.business_payment_providers_sync_secrets_configured()
  from public, anon, authenticated;
revoke all on function public.business_payment_providers_lock_owner_flags()
  from public, anon, authenticated;

-- Owner view: без ciphertext и fingerprint; security_invoker + RLS базовой таблицы.
drop view if exists public.business_payment_providers_owner;
create view public.business_payment_providers_owner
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

-- Owner: только безопасное отключение. Активация — service_role / серверный API.
-- RETURNS void: не отдаём строку таблицы (ciphertext/fingerprint) клиенту.
drop function if exists public.deactivate_business_payment_provider(uuid);
create function public.deactivate_business_payment_provider(p_provider_id uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_business_id uuid := public.current_business_id();
begin
  if auth.uid() is null then
    raise exception 'NFCMENU: нужна сессия владельца';
  end if;

  if v_business_id is null then
    raise exception 'NFCMENU: заведение владельца не найдено';
  end if;

  if p_provider_id is null then
    raise exception 'NFCMENU: не указан платёжный аккаунт';
  end if;

  update public.business_payment_providers
  set is_active = false
  where id = p_provider_id
    and business_id = v_business_id;

  if not found then
    raise exception 'NFCMENU: платёжный аккаунт не найден';
  end if;
end;
$$;

revoke all on function public.deactivate_business_payment_provider(uuid) from public, anon;
grant execute on function public.deactivate_business_payment_provider(uuid) to authenticated;

-- Связь платежей с аккаунтом провайдера (nullable; старые строки остаются NULL)
alter table public.order_payments
  add column if not exists provider_account_id uuid;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.order_payments'::regclass
      and conname = 'order_payments_provider_account_fkey'
  ) then
    alter table public.order_payments
      add constraint order_payments_provider_account_fkey
      foreign key (provider_account_id)
      references public.business_payment_providers (id)
      on delete set null;
  end if;
end $$;

create index if not exists order_payments_provider_account_idx
  on public.order_payments (provider_account_id)
  where provider_account_id is not null;

-- Запрет чужого business_id / provider; is_active только при первой привязке; NULL не трогаем.
-- Совместимо с 61: на INSERT сначала align_with_order (business_id), затем этот guard.
create or replace function public.order_payments_provider_account_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  v_business_id uuid;
  v_provider text;
  v_is_active boolean;
begin
  if new.provider_account_id is null then
    return new;
  end if;

  select p.business_id, p.provider, p.is_active
    into v_business_id, v_provider, v_is_active
  from public.business_payment_providers p
  where p.id = new.provider_account_id
  for share;

  if v_business_id is null then
    raise exception 'NFCMENU: аккаунт платёжного провайдера не найден';
  end if;

  if v_business_id is distinct from new.business_id then
    raise exception 'NFCMENU: нельзя привязать платёжный аккаунт другого заведения';
  end if;

  if new.provider is not null and new.provider is distinct from v_provider then
    raise exception 'NFCMENU: provider платежа не совпадает с аккаунтом провайдера';
  end if;

  if tg_op = 'INSERT'
     or new.provider_account_id is distinct from old.provider_account_id then
    if coalesce(v_is_active, false) = false then
      raise exception 'NFCMENU: нельзя привязать неактивный платёжный аккаунт';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists order_payments_provider_account_guard on public.order_payments;
create trigger order_payments_provider_account_guard
before insert or update of provider_account_id, business_id, provider
on public.order_payments
for each row
execute function public.order_payments_provider_account_guard();

revoke all on function public.order_payments_provider_account_guard() from public, anon, authenticated;

-- ПРОВЕРКА
select
  '62-business-payment-providers' as migration,
  to_regclass('public.business_payment_providers') is not null as providers_table_ok,
  to_regclass('public.business_payment_providers_owner') is not null as owner_view_ok,
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'business_payment_providers'
      and column_name = 'secrets_configured'
  ) as secrets_configured_ok,
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'order_payments'
      and column_name = 'provider_account_id'
  ) as provider_account_id_ok,
  exists (
    select 1 from pg_constraint
    where conrelid = 'public.order_payments'::regclass
      and conname = 'order_payments_provider_account_fkey'
  ) as provider_account_fk_ok,
  (
    to_regprocedure('public.deactivate_business_payment_provider(uuid)') is not null
    and exists (
      select 1
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      join pg_type t on t.oid = p.prorettype
      where n.nspname = 'public'
        and p.proname = 'deactivate_business_payment_provider'
        and p.pronargs = 1
        and t.typname = 'void'
    )
  ) as deactivate_rpc_ok,
  has_table_privilege('anon', 'public.business_payment_providers', 'select') as anon_providers_select_should_be_false,
  has_column_privilege('authenticated', 'public.business_payment_providers', 'merchant_login', 'select') as auth_merchant_select_ok,
  has_column_privilege('authenticated', 'public.business_payment_providers', 'secrets_configured', 'select') as auth_secrets_configured_select_ok,
  has_column_privilege('authenticated', 'public.business_payment_providers', 'secrets_fingerprint', 'select') as auth_fingerprint_select_should_be_false,
  has_column_privilege('authenticated', 'public.business_payment_providers', 'password1_ciphertext', 'select') as auth_password1_select_should_be_false,
  has_column_privilege('authenticated', 'public.business_payment_providers', 'password2_ciphertext', 'select') as auth_password2_select_should_be_false,
  has_column_privilege('authenticated', 'public.business_payment_providers', 'is_active', 'update') as auth_is_active_update_should_be_false,
  has_column_privilege('authenticated', 'public.business_payment_providers', 'is_active', 'insert') as auth_is_active_insert_should_be_false,
  has_table_privilege('authenticated', 'public.business_payment_providers_owner', 'select') as auth_owner_view_select_ok,
  has_function_privilege('authenticated', 'public.deactivate_business_payment_provider(uuid)', 'execute') as auth_deactivate_execute_ok,
  has_function_privilege('anon', 'public.deactivate_business_payment_provider(uuid)', 'execute') as anon_deactivate_execute_should_be_false,
  has_table_privilege('service_role', 'public.business_payment_providers', 'update') as service_providers_update_ok;

COMMIT;
