-- NFCMENU safe-migrations / 84: бот Telegram Mini App заведения
-- ============================================================================
-- Один активный гостевой бот на business_id.
-- Не трогает staff-бота, business_notification_recipients, orders, кассу и PUSH.
-- Токен хранится только шифротекстом. SQL не содержит секретов.
-- Применять вручную в Supabase SQL Editor после ревью. Не из CI.

do $$
begin
  if to_regclass('public.businesses') is null then
    raise exception 'NFCMENU 84: нет public.businesses — стоп';
  end if;
  if to_regprocedure('public.set_updated_at()') is null then
    raise exception 'NFCMENU 84: нет set_updated_at() — стоп';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'NFCMENU 84: нет роли service_role — стоп';
  end if;
end $$;

create table if not exists public.venue_telegram_bots (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  bot_id text not null
    constraint venue_telegram_bots_bot_id_shape
      check (bot_id ~ '^[0-9]{1,20}$'),
  username text not null
    constraint venue_telegram_bots_username_shape
      check (username ~ '^[A-Za-z0-9_]{5,32}$'),
  status text not null
    constraint venue_telegram_bots_status_check
      check (status in ('active', 'disconnected')),
  token_ciphertext text
    constraint venue_telegram_bots_token_len
      check (token_ciphertext is null or char_length(token_ciphertext) between 16 and 800),
  token_key_version integer not null default 1
    constraint venue_telegram_bots_key_version_check
      check (token_key_version between 1 and 100),
  webhook_secret_hash text
    constraint venue_telegram_bots_secret_hash_shape
      check (
        webhook_secret_hash is null
        or webhook_secret_hash ~ '^[a-f0-9]{64}$'
      ),
  web_app_url text not null
    constraint venue_telegram_bots_web_app_url_len
      check (char_length(web_app_url) between 12 and 300),
  last_error text not null default ''
    constraint venue_telegram_bots_last_error_len
      check (char_length(last_error) <= 180),
  connected_at timestamptz,
  disconnected_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint venue_telegram_bots_active_secrets check (
    status <> 'active'
    or (
      token_ciphertext is not null
      and webhook_secret_hash is not null
      and disconnected_at is null
    )
  )
);

comment on table public.venue_telegram_bots is
  'NFCMENU 84: гостевой Telegram-бот заведения. Не staff-бот и не токен уведомлений персоналу.';

create unique index if not exists venue_telegram_bots_business_uidx
  on public.venue_telegram_bots (business_id);

create unique index if not exists venue_telegram_bots_active_bot_uidx
  on public.venue_telegram_bots (bot_id)
  where status = 'active';

create unique index if not exists venue_telegram_bots_active_secret_uidx
  on public.venue_telegram_bots (webhook_secret_hash)
  where status = 'active' and webhook_secret_hash is not null;

drop trigger if exists venue_telegram_bots_set_updated_at on public.venue_telegram_bots;
create trigger venue_telegram_bots_set_updated_at
before update on public.venue_telegram_bots
for each row execute function public.set_updated_at();

alter table public.venue_telegram_bots enable row level security;

revoke all on table public.venue_telegram_bots from public, anon, authenticated;
grant select, insert, update, delete on table public.venue_telegram_bots to service_role;
