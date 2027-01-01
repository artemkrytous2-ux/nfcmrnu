-- NFCMENU safe-migrations / 88: Owner cabinet Web Push for new orders
-- Аддитивно. Не применять на Production без согласования.
-- Зависит от: businesses, orders, cashier_order_push_outbox (77).
-- НЕ меняет: guest push, marketing push, Telegram outbox, cashier_push_subscriptions DDL.
--
-- Модель:
--   owner_order_push_subscriptions — устройства владельца (endpoint UNIQUE)
--   Доставка идёт тем же cashier_order_push_outbox + worker (fan-out на owner subs)
--   Владелец НЕ обязан быть кассиром

do $$
begin
  if to_regclass('public.businesses') is null then
    raise exception 'NFCMENU 88: нет public.businesses — стоп';
  end if;
  if to_regclass('public.orders') is null then
    raise exception 'NFCMENU 88: нет public.orders — стоп';
  end if;
  if to_regclass('public.cashier_order_push_outbox') is null then
    raise exception 'NFCMENU 88: нет cashier_order_push_outbox — сначала 77';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'NFCMENU 88: нет роли service_role — стоп';
  end if;
end $$;

create table if not exists public.owner_order_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null,
  business_id uuid not null references public.businesses (id) on delete cascade,
  endpoint text not null
    constraint owner_order_push_subscriptions_endpoint_len
      check (char_length(endpoint) between 10 and 2048),
  p256dh text not null
    constraint owner_order_push_subscriptions_p256dh_len
      check (char_length(p256dh) between 8 and 512),
  auth text not null
    constraint owner_order_push_subscriptions_auth_len
      check (char_length(auth) between 8 and 512),
  user_agent text not null default ''
    constraint owner_order_push_subscriptions_ua_len
      check (char_length(user_agent) <= 240),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  constraint owner_order_push_subscriptions_endpoint_uidx unique (endpoint)
);

create index if not exists owner_order_push_subscriptions_business_idx
  on public.owner_order_push_subscriptions (business_id, created_at desc);

create index if not exists owner_order_push_subscriptions_owner_idx
  on public.owner_order_push_subscriptions (owner_user_id);

comment on table public.owner_order_push_subscriptions is
  'NFCMENU 88: Web Push endpoints владельца заведения (кабинет /admin). Не кассир.';

alter table public.owner_order_push_subscriptions enable row level security;
revoke all on table public.owner_order_push_subscriptions from public, anon, authenticated;
grant select, insert, update, delete on table public.owner_order_push_subscriptions to service_role;

-- Owner may only manage own rows via future authenticated RPCs if added; worker uses service_role.

select
  to_regclass('public.owner_order_push_subscriptions') is not null as owner_subs_ok;
