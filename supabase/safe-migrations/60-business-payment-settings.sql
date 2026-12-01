-- NFCMENU safe-migrations / 60-business-payment-settings
-- Аддитивно: ТОЛЬКО новая таблица + RLS/grants.
-- Не меняет businesses, orders, order_items, place_order, Telegram outbox, schema.sql.
-- Повторный запуск безопасен (IF NOT EXISTS / drop policy if exists).

BEGIN;

do $$
begin
  if to_regclass('public.businesses') is null then
    raise exception 'NFCMENU 60: нет public.businesses — стоп';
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
      'NFCMENU 60: нужна public.current_business_id() без аргументов, returns uuid — стоп';
  end if;
end $$;

create table if not exists public.business_payment_settings (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  on_pickup_enabled boolean not null default true,
  manual_transfer_enabled boolean not null default false,
  online_enabled boolean not null default false,
  manual_transfer_instructions text not null default '',
  preferred_online_provider text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint business_payment_settings_business_id_key unique (business_id),
  constraint business_payment_settings_instructions_length
    check (char_length(manual_transfer_instructions) <= 2000),
  constraint business_payment_settings_preferred_online_provider_check
    check (
      preferred_online_provider is null
      or preferred_online_provider in ('yookassa', 'robokassa')
    ),
  constraint business_payment_settings_online_provider_required
    check (
      online_enabled = false
      or preferred_online_provider is not null
    )
);

-- updated_at: только если уже есть общий триггер-хелпер проекта
do $$
begin
  if exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'set_updated_at'
  ) then
    drop trigger if exists business_payment_settings_set_updated_at
      on public.business_payment_settings;
    create trigger business_payment_settings_set_updated_at
      before update on public.business_payment_settings
      for each row
      execute function public.set_updated_at();
  end if;
end $$;

alter table public.business_payment_settings enable row level security;

drop policy if exists "Owner reads own payment settings"
  on public.business_payment_settings;
create policy "Owner reads own payment settings"
on public.business_payment_settings for select
to authenticated
using (business_id = public.current_business_id());

drop policy if exists "Owner inserts own payment settings"
  on public.business_payment_settings;
create policy "Owner inserts own payment settings"
on public.business_payment_settings for insert
to authenticated
with check (business_id = public.current_business_id());

drop policy if exists "Owner updates own payment settings"
  on public.business_payment_settings;
create policy "Owner updates own payment settings"
on public.business_payment_settings for update
to authenticated
using (business_id = public.current_business_id())
with check (business_id = public.current_business_id());

-- DELETE владельцу не даём (настройки живут с заведением; cascade с businesses)

revoke all on table public.business_payment_settings from public, anon, authenticated;
grant select, insert, update on table public.business_payment_settings to authenticated;
grant all on table public.business_payment_settings to service_role;

-- ПРОВЕРКА
select
  '60-business-payment-settings' as migration,
  to_regclass('public.business_payment_settings') is not null as table_ok,
  exists (
    select 1 from pg_constraint
    where conrelid = 'public.business_payment_settings'::regclass
      and conname = 'business_payment_settings_business_id_key'
  ) as unique_business_ok,
  has_table_privilege('anon', 'public.business_payment_settings', 'select') as anon_select_should_be_false,
  has_table_privilege('authenticated', 'public.business_payment_settings', 'select') as auth_select_ok,
  has_table_privilege('authenticated', 'public.business_payment_settings', 'delete') as auth_delete_should_be_false,
  has_table_privilege('service_role', 'public.business_payment_settings', 'select') as service_select_ok;

COMMIT;
