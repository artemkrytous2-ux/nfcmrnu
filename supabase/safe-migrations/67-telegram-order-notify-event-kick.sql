-- NFCMENU safe-migrations / 67-telegram-order-notify-event-kick
-- Цель: мгновенный запуск worker после enqueue (pg_net), без синхронной
-- отправки Telegram в транзакции заказа. Cron остаётся резервом.
--
-- Не применять автоматически на Production без согласования.
-- Не меняет: DEFAULT_TIMEOUT_SEC / claim lease / backoff в TS,
-- формат сообщений, Robokassa, guest checkout API.
--
-- Зависит от:
--  - 59-telegram-order-notification-outbox.sql (outbox + enqueue)
--  - extensions pg_net + vault (как у текущего Cron job)
--  - Vault secret name: telegram_order_notify_cron_secret
--  - Опционально Vault: telegram_order_notify_worker_url
--    (иначе https://nfcmenu.pro/api/internal/telegram-order-notifications)
--
-- После применения на Production вручную:
--  изменить schedule Cron job nfcmenu-telegram-order-notifications
--  с "* * * * *" на "*/5 * * * *" (резерв раз в 5 минут).
--  Команду HTTP job не менять.

-- ---------------------------------------------------------------------------
-- 1) Мгновенный kick worker через pg_net (после COMMIT транзакции заказа)
-- ---------------------------------------------------------------------------
create or replace function public.kick_telegram_order_notification_worker()
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_secret text;
  v_url text;
  v_request_id bigint;
begin
  -- Без pg_net — тихий no-op (резервный Cron подхватит pending).
  if to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') is null then
    return null;
  end if;

  begin
    select trim(ds.decrypted_secret)
    into v_secret
    from vault.decrypted_secrets ds
    where ds.name = 'telegram_order_notify_cron_secret'
    limit 1;
  exception
    when undefined_table then
      return null;
    when undefined_object then
      return null;
    when others then
      return null;
  end;

  if v_secret is null or char_length(v_secret) = 0 then
    return null;
  end if;

  begin
    select trim(ds.decrypted_secret)
    into v_url
    from vault.decrypted_secrets ds
    where ds.name = 'telegram_order_notify_worker_url'
    limit 1;
  exception
    when others then
      v_url := null;
  end;

  if v_url is null or char_length(v_url) = 0 then
    v_url := 'https://nfcmenu.pro/api/internal/telegram-order-notifications';
  end if;

  begin
    -- Запрос ставится в очередь pg_net и уходит после COMMIT.
    select net.http_post(
      url := v_url,
      body := '{"limit":40}'::jsonb,
      params := '{}'::jsonb,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || v_secret
      ),
      timeout_milliseconds := 15000
    )
    into v_request_id;
  exception
    when others then
      return null;
  end;

  return v_request_id;
exception
  when others then
    return null;
end;
$$;

revoke all on function public.kick_telegram_order_notification_worker() from public, anon, authenticated;
grant execute on function public.kick_telegram_order_notification_worker() to service_role;

comment on function public.kick_telegram_order_notification_worker() is
  'Асинхронный HTTP POST к Telegram outbox worker (pg_net). Ошибки глотаются — Cron резерв.';

-- ---------------------------------------------------------------------------
-- 2) Очистка только финальных старых строк (sent / failed)
-- ---------------------------------------------------------------------------
create or replace function public.cleanup_telegram_order_notification_outbox(
  p_sent_retention_days integer default 14,
  p_failed_retention_days integer default 30,
  p_limit integer default 500
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_sent_days integer := greatest(1, least(coalesce(p_sent_retention_days, 14), 3650));
  v_failed_days integer := greatest(1, least(coalesce(p_failed_retention_days, 30), 3650));
  v_limit integer := greatest(1, least(coalesce(p_limit, 500), 5000));
  v_deleted integer := 0;
begin
  -- Только terminal-статусы. pending / processing не трогаем.
  -- failed здесь — окончательный статус после исчерпания попыток (не retry pending).
  with doomed as (
    select q.id
    from public.telegram_order_notification_outbox q
    where (
        q.status = 'sent'
        and q.sent_at is not null
        and q.sent_at < clock_timestamp() - make_interval(days => v_sent_days)
      )
      or (
        q.status = 'failed'
        and q.updated_at < clock_timestamp() - make_interval(days => v_failed_days)
      )
    order by q.updated_at
    limit v_limit
  ),
  deleted as (
    delete from public.telegram_order_notification_outbox q
    using doomed d
    where q.id = d.id
      and q.status in ('sent', 'failed')
    returning q.id
  )
  select count(*)::integer into v_deleted from deleted;

  return coalesce(v_deleted, 0);
exception
  when others then
    return 0;
end;
$$;

revoke all on function public.cleanup_telegram_order_notification_outbox(integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.cleanup_telegram_order_notification_outbox(integer, integer, integer)
  to service_role;

comment on function public.cleanup_telegram_order_notification_outbox(integer, integer, integer) is
  'Удаляет только старые sent/failed. pending/processing сохраняет. Dedup-окно = retention sent.';

-- ---------------------------------------------------------------------------
-- 3) enqueue: после вставки jobs — kick; изредка cleanup
-- ---------------------------------------------------------------------------
create or replace function public.enqueue_telegram_order_notification(
  p_business_id uuid,
  p_order_id uuid,
  p_event_type text default 'order_created'
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_event text := lower(trim(coalesce(p_event_type, '')));
  v_count integer := 0;
begin
  if p_business_id is null or p_order_id is null then
    raise exception 'Некорректные параметры enqueue';
  end if;
  if v_event <> 'order_created' then
    raise exception 'Некорректный тип события enqueue';
  end if;

  with inserted as (
    insert into public.telegram_order_notification_outbox (
      business_id, order_id, recipient_id, event_type, dedup_key,
      status, next_attempt_at, created_at, updated_at
    )
    select
      p_business_id,
      p_order_id,
      r.id,
      v_event,
      md5(p_order_id::text || ':' || r.id::text || ':' || v_event),
      'pending',
      clock_timestamp(),
      clock_timestamp(),
      clock_timestamp()
    from public.business_notification_recipients r
    where r.business_id = p_business_id
      and r.channel = 'telegram'
      and r.active
    on conflict (dedup_key) do nothing
    returning id
  )
  select count(*)::integer into v_count from inserted;

  -- Событийный запуск только если реально появились новые jobs.
  -- pg_net отправит HTTP после COMMIT; при сбое kick Cron подберёт pending.
  if v_count > 0 then
    perform public.kick_telegram_order_notification_worker();
  end if;

  -- Редкая очистка terminal-строк (не чаще ~1/40 enqueue).
  if p_order_id is not null and (hashtext(p_order_id::text) % 40) = 0 then
    perform public.cleanup_telegram_order_notification_outbox(14, 30, 500);
  end if;

  return v_count;
end;
$$;

revoke all on function public.enqueue_telegram_order_notification(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.enqueue_telegram_order_notification(uuid, uuid, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- ПРОВЕРКА (READ-ONLY asserts в конце миграции)
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.kick_telegram_order_notification_worker()') is null then
    raise exception 'NFCMENU 67: нет kick_telegram_order_notification_worker';
  end if;
  if to_regprocedure('public.cleanup_telegram_order_notification_outbox(integer, integer, integer)') is null then
    raise exception 'NFCMENU 67: нет cleanup_telegram_order_notification_outbox';
  end if;
  if to_regprocedure('public.enqueue_telegram_order_notification(uuid, uuid, text)') is null then
    raise exception 'NFCMENU 67: нет enqueue_telegram_order_notification';
  end if;
end;
$$;

select
  to_regprocedure('public.kick_telegram_order_notification_worker()') is not null as kick_ok,
  to_regprocedure('public.cleanup_telegram_order_notification_outbox(integer, integer, integer)') is not null as cleanup_ok,
  to_regprocedure('public.enqueue_telegram_order_notification(uuid, uuid, text)') is not null as enqueue_ok,
  to_regprocedure('net.http_post(text, jsonb, jsonb, jsonb, integer)') is not null as pg_net_http_post_ok;
