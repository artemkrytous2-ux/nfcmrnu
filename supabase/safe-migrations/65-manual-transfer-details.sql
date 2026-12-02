-- NFCMENU safe-migrations / 65-manual-transfer-details
-- Аддитивно: публичные реквизиты перевода на business_payment_settings.
-- Не меняет 60–64, orders, order_payments RPC, online_enabled, schema.sql монолит.
-- Повторный запуск безопасен (ADD COLUMN IF NOT EXISTS).

BEGIN;

do $$
begin
  if to_regclass('public.business_payment_settings') is null then
    raise exception
      'NFCMENU 65: нет public.business_payment_settings — сначала 60-business-payment-settings.sql';
  end if;
end $$;

alter table public.business_payment_settings
  add column if not exists manual_transfer_account text not null default '';

alter table public.business_payment_settings
  add column if not exists manual_transfer_bank text not null default '';

alter table public.business_payment_settings
  add column if not exists manual_transfer_recipient_name text not null default '';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.business_payment_settings'::regclass
      and conname = 'business_payment_settings_account_length'
  ) then
    alter table public.business_payment_settings
      add constraint business_payment_settings_account_length
      check (char_length(manual_transfer_account) <= 80);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.business_payment_settings'::regclass
      and conname = 'business_payment_settings_bank_length'
  ) then
    alter table public.business_payment_settings
      add constraint business_payment_settings_bank_length
      check (char_length(manual_transfer_bank) <= 120);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.business_payment_settings'::regclass
      and conname = 'business_payment_settings_recipient_name_length'
  ) then
    alter table public.business_payment_settings
      add constraint business_payment_settings_recipient_name_length
      check (char_length(manual_transfer_recipient_name) <= 80);
  end if;
end $$;

comment on column public.business_payment_settings.manual_transfer_account is
  'Публичный номер телефона/счёта для перевода гостю (не секрет платёжного провайдера).';
comment on column public.business_payment_settings.manual_transfer_bank is
  'Публичное название банка для перевода гостю.';
comment on column public.business_payment_settings.manual_transfer_recipient_name is
  'Необязательное имя получателя перевода для гостя.';

-- ПРОВЕРКА
select
  '65-manual-transfer-details' as migration,
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'business_payment_settings'
      and column_name = 'manual_transfer_account'
  ) as account_ok,
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'business_payment_settings'
      and column_name = 'manual_transfer_bank'
  ) as bank_ok,
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'business_payment_settings'
      and column_name = 'manual_transfer_recipient_name'
  ) as recipient_ok,
  has_table_privilege('anon', 'public.business_payment_settings', 'select') as anon_select_should_be_false;

COMMIT;
