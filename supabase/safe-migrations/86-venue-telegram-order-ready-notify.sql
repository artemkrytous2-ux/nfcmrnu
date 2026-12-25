-- NFCMENU safe-migrations / 86: отметка Telegram-уведомления о готовности
-- ============================================================================
-- Добавляет ready_notified_at к привязке Telegram-гостя.
-- Не меняет orders, кассу, staff-бота, Web Push и маркетинговые рассылки.
-- Применять вручную после 85. Не из CI. SQL не содержит секретов.

do $$
begin
  if to_regclass('public.orders') is null then
    raise exception 'NFCMENU 86: нет public.orders — стоп';
  end if;
  if to_regclass('public.businesses') is null then
    raise exception 'NFCMENU 86: нет public.businesses — стоп';
  end if;
  if to_regclass('public.venue_telegram_bots') is null then
    raise exception 'NFCMENU 86: нет public.venue_telegram_bots — сначала примените 84';
  end if;
  if to_regclass('public.venue_telegram_order_guests') is null then
    raise exception 'NFCMENU 86: нет public.venue_telegram_order_guests — сначала примените 85';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'NFCMENU 86: нет роли service_role — стоп';
  end if;
end $$;

alter table public.venue_telegram_order_guests
  add column if not exists ready_notified_at timestamptz;

comment on column public.venue_telegram_order_guests.ready_notified_at is
  'NFCMENU 86: время успешной отправки гостю «заказ готов». Повтор статуса не шлёт второе сообщение.';

create index if not exists venue_telegram_order_guests_ready_pending_idx
  on public.venue_telegram_order_guests (business_id, created_at desc)
  where ready_notified_at is null;
