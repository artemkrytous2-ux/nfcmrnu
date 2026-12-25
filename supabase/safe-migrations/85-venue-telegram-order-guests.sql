-- NFCMENU safe-migrations / 85: гость Telegram у существующего заказа
-- ============================================================================
-- Не создаёт отдельную очередь и не меняет orders / place_order / кассу.
-- Нужна для следующих этапов: уведомления о готовности и история заказов.
-- Применять вручную после 84. Не из CI. SQL не содержит секретов.

do $$
begin
  if to_regclass('public.orders') is null then
    raise exception 'NFCMENU 85: нет public.orders — стоп';
  end if;
  if to_regclass('public.businesses') is null then
    raise exception 'NFCMENU 85: нет public.businesses — стоп';
  end if;
  if to_regclass('public.venue_telegram_bots') is null then
    raise exception 'NFCMENU 85: нет public.venue_telegram_bots — сначала примените 84';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'NFCMENU 85: нет роли service_role — стоп';
  end if;
end $$;

create table if not exists public.venue_telegram_order_guests (
  order_id uuid primary key references public.orders (id) on delete cascade,
  business_id uuid not null references public.businesses (id) on delete cascade,
  telegram_user_id text not null
    constraint venue_telegram_order_guests_user_shape
      check (telegram_user_id ~ '^[0-9]{1,20}$'),
  telegram_username text not null default ''
    constraint venue_telegram_order_guests_username_len
      check (char_length(telegram_username) <= 32),
  telegram_first_name text not null default ''
    constraint venue_telegram_order_guests_name_len
      check (char_length(telegram_first_name) <= 80),
  created_at timestamptz not null default now()
);

comment on table public.venue_telegram_order_guests is
  'NFCMENU 85: подтверждённый Telegram-гость существующего заказа. Не отдельная база заказов.';

create index if not exists venue_telegram_order_guests_business_user_idx
  on public.venue_telegram_order_guests (business_id, telegram_user_id, created_at desc);

create or replace function public.venue_telegram_order_guests_same_business()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if not exists (
    select 1
    from public.orders o
    where o.id = new.order_id
      and o.business_id = new.business_id
  ) then
    raise exception 'NFCMENU 85: заказ не принадлежит этому заведению';
  end if;
  return new;
end;
$$;

revoke all on function public.venue_telegram_order_guests_same_business() from public, anon, authenticated;
grant execute on function public.venue_telegram_order_guests_same_business() to service_role;

drop trigger if exists venue_telegram_order_guests_same_business on public.venue_telegram_order_guests;
create trigger venue_telegram_order_guests_same_business
before insert or update on public.venue_telegram_order_guests
for each row execute function public.venue_telegram_order_guests_same_business();

alter table public.venue_telegram_order_guests enable row level security;

revoke all on table public.venue_telegram_order_guests from public, anon, authenticated;
grant select, insert, update, delete on table public.venue_telegram_order_guests to service_role;
