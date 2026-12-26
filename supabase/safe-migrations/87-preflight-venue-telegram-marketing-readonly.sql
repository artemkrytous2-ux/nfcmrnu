-- NFCMENU safe-migrations / 87 preflight (READ-ONLY)
-- Проверить перед apply 87. Не меняет данные.
-- Подписка только через /start бота (без бэкфилла старых гостей).

select
  '87-preflight-venue-telegram-marketing' as check_name,
  to_regclass('public.businesses') is not null as businesses_ok,
  to_regclass('public.business_push_campaigns') is not null as campaigns_ok,
  to_regclass('public.business_push_campaign_deliveries') is not null as push_deliveries_ok,
  to_regclass('public.guest_venue_push_subscriptions') is not null as push_subs_ok,
  to_regclass('public.venue_telegram_bots') is not null as venue_bots_ok,
  to_regprocedure('public.create_business_push_campaign(uuid,text,text)') is not null as create_rpc_ok,
  to_regprocedure('public.get_business_push_campaign_quota(uuid)') is not null as quota_rpc_ok,
  to_regprocedure('public.claim_business_push_campaign_deliveries(integer,integer,integer)') is not null as claim_rpc_ok,
  to_regclass('public.guest_venue_telegram_marketing') is null as telegram_subscription_absent_ok,
  to_regclass('public.business_push_campaign_telegram_deliveries') is null as telegram_deliveries_absent_ok,
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'business_push_campaigns'
      and column_name = 'telegram_recipients_total'
  ) as telegram_campaign_cols_present;
