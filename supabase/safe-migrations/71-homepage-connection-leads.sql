-- NFCMENU safe-migrations / 71: homepage_connection_leads
-- Заявки на подключение / покупку с публичной главной страницы.
-- Вставка только через service_role (публичный API). Чтение/обновление — superadmin.
-- НЕ применять автоматически из CI/агента без явной команды.

do $$
begin
  if not exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'is_superadmin'
  ) then
    raise exception 'NFCMENU 71: нет is_superadmin() — стоп';
  end if;

  if not exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'set_updated_at'
  ) then
    raise exception 'NFCMENU 71: нет set_updated_at() — стоп';
  end if;
end $$;

create table if not exists public.homepage_connection_leads (
  id uuid primary key default gen_random_uuid(),
  contact_phone text not null
    constraint homepage_connection_leads_phone_check
    check (contact_phone ~ '^\+[1-9][0-9]{7,14}$'),
  offer_code text not null
    constraint homepage_connection_leads_offer_code_length
    check (char_length(offer_code) between 2 and 64),
  offer_title text not null
    constraint homepage_connection_leads_offer_title_length
    check (char_length(trim(offer_title)) between 1 and 160),
  amount_rub integer not null
    constraint homepage_connection_leads_amount_check
    check (amount_rub > 0 and amount_rub <= 1000000),
  source_label text not null
    constraint homepage_connection_leads_source_length
    check (char_length(trim(source_label)) between 1 and 160),
  status text not null default 'new'
    constraint homepage_connection_leads_status_check
    check (status in ('new', 'processed')),
  client_ip text
    constraint homepage_connection_leads_ip_length
    check (client_ip is null or char_length(client_ip) <= 64),
  idempotency_key text
    constraint homepage_connection_leads_idem_length
    check (idempotency_key is null or char_length(idempotency_key) between 8 and 80),
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint homepage_connection_leads_processed_state check (
    (status = 'processed' and processed_at is not null)
    or (status = 'new' and processed_at is null)
  )
);

comment on table public.homepage_connection_leads is
  'Заявки с главной NFCMENU: тариф/услуга, зафиксированная цена, телефон. Не путать с activation_requests.';

create index if not exists homepage_connection_leads_status_created_idx
  on public.homepage_connection_leads (status, created_at desc);

create index if not exists homepage_connection_leads_phone_created_idx
  on public.homepage_connection_leads (contact_phone, created_at desc);

create index if not exists homepage_connection_leads_offer_created_idx
  on public.homepage_connection_leads (offer_code, created_at desc);

drop index if exists public.homepage_connection_leads_idempotency_uidx;
create unique index homepage_connection_leads_idempotency_uidx
  on public.homepage_connection_leads (idempotency_key)
  where idempotency_key is not null;

drop trigger if exists homepage_connection_leads_set_updated_at on public.homepage_connection_leads;
create trigger homepage_connection_leads_set_updated_at
before update on public.homepage_connection_leads
for each row execute function public.set_updated_at();

alter table public.homepage_connection_leads enable row level security;

revoke all on table public.homepage_connection_leads from public, anon;
-- authenticated: только superadmin через RLS; anon без доступа.
grant select, update on table public.homepage_connection_leads to authenticated;
grant select, insert, update, delete on table public.homepage_connection_leads to service_role;

drop policy if exists "Superadmin reads homepage connection leads" on public.homepage_connection_leads;
create policy "Superadmin reads homepage connection leads"
on public.homepage_connection_leads for select
to authenticated
using (public.is_superadmin());

drop policy if exists "Superadmin updates homepage connection leads" on public.homepage_connection_leads;
create policy "Superadmin updates homepage connection leads"
on public.homepage_connection_leads for update
to authenticated
using (public.is_superadmin())
with check (public.is_superadmin());

-- ПРОВЕРКА
select
  '71-homepage-connection-leads' as migration,
  to_regclass('public.homepage_connection_leads') is not null as table_ok,
  (
    select count(*) from pg_policies
    where schemaname = 'public' and tablename = 'homepage_connection_leads'
  ) as policy_count;
