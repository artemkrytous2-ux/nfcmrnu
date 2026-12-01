-- NFCMENU safe-migrations / 64-guest-order-payment-cashier-actions
-- Этап A (фундамент):
--  1) place_guest_order_idempotent + опциональный p_payment_method → одна строка order_payments
--     (manual_transfer/awaiting_payment | on_pickup/pending). Без online/Robokassa.
--  2) Общие SECURITY DEFINER RPC кассира (канал-агностичные: telegram|max):
--     confirm manual transfer / accept order / mark ready.
-- Не меняет 60–63, Robokassa, online_enabled, schema.sql монолит.
-- Не включает адаптеры Telegram/MAX UI/кнопки (следующие этапы).
-- Обратная совместимость: без p_payment_method поведение как раньше (платёж не создаётся).
-- Повторный apply: drop function if exists / create or replace / revoke+grant.

BEGIN;

do $$
begin
  if to_regclass('public.orders') is null then
    raise exception 'NFCMENU 64: нет public.orders — стоп';
  end if;
  if to_regclass('public.order_payments') is null then
    raise exception 'NFCMENU 64: нет public.order_payments — сначала 61';
  end if;
  if to_regclass('public.guest_order_requests') is null then
    raise exception 'NFCMENU 64: нет public.guest_order_requests — сначала 55/59';
  end if;
  if to_regclass('public.business_notification_recipients') is null then
    raise exception 'NFCMENU 64: нет public.business_notification_recipients — сначала 57';
  end if;
  if to_regprocedure(
    'public.place_order(uuid, text, text, text, text, text, text, jsonb)'
  ) is null then
    raise exception 'NFCMENU 64: нет public.place_order(...) — стоп';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Внутренний helper: активный получатель уведомлений (telegram|max), без обходов.
-- ---------------------------------------------------------------------------
create or replace function public.assert_active_cashier_recipient(
  p_business_id uuid,
  p_channel text,
  p_external_chat_id text
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_channel text := lower(trim(coalesce(p_channel, '')));
  v_chat text := trim(coalesce(p_external_chat_id, ''));
  v_recipient_id uuid;
  v_blocked boolean;
  v_archived boolean;
begin
  if p_business_id is null then
    raise exception 'NFCMENU: не указано заведение';
  end if;

  if v_channel not in ('telegram', 'max') then
    raise exception 'NFCMENU: некорректный канал кассира';
  end if;

  if char_length(v_chat) < 1 or char_length(v_chat) > 64 then
    raise exception 'NFCMENU: некорректный идентификатор чата кассира';
  end if;

  select b.is_blocked, b.is_archived
    into v_blocked, v_archived
  from public.businesses b
  where b.id = p_business_id;

  if not found then
    raise exception 'NFCMENU: заведение не найдено';
  end if;

  if coalesce(v_blocked, false) or coalesce(v_archived, false) then
    raise exception 'NFCMENU: заведение заблокировано или в архиве';
  end if;

  select r.id
    into v_recipient_id
  from public.business_notification_recipients r
  where r.business_id = p_business_id
    and r.channel = v_channel
    and r.external_chat_id = v_chat
    and r.active = true
  limit 1;

  if v_recipient_id is null then
    raise exception 'NFCMENU: кассир не привязан к заведению';
  end if;

  return v_recipient_id;
end;
$$;

revoke all on function public.assert_active_cashier_recipient(uuid, text, text)
  from public, anon, authenticated;
-- Вызывается только из других SECURITY DEFINER функций ниже; наружу не выдаём.
revoke all on function public.assert_active_cashier_recipient(uuid, text, text)
  from service_role;

-- ---------------------------------------------------------------------------
-- Кассир: подтвердить перевод (только order_payments, только manual_transfer).
-- ---------------------------------------------------------------------------
create or replace function public.cashier_confirm_manual_transfer(
  p_order_id uuid,
  p_channel text,
  p_external_chat_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_order public.orders%rowtype;
  v_payment public.order_payments%rowtype;
  v_recipient_id uuid;
begin
  if p_order_id is null then
    raise exception 'NFCMENU: не указан заказ';
  end if;

  select *
    into v_order
  from public.orders o
  where o.id = p_order_id
  for share;

  if not found then
    raise exception 'NFCMENU: заказ не найден';
  end if;

  v_recipient_id := public.assert_active_cashier_recipient(
    v_order.business_id,
    p_channel,
    p_external_chat_id
  );

  -- Отменённый заказ: подтверждение перевода запрещено (в т.ч. без replay paid).
  if v_order.status = 'cancelled' then
    raise exception 'NFCMENU: нельзя подтвердить оплату отменённого заказа';
  end if;

  select *
    into v_payment
  from public.order_payments p
  where p.order_id = v_order.id
    and p.business_id = v_order.business_id
  order by p.created_at desc
  for update
  limit 1;

  if not found then
    raise exception 'NFCMENU: платёж по заказу не найден';
  end if;

  if v_payment.method is distinct from 'manual_transfer' then
    raise exception 'NFCMENU: подтверждение перевода недоступно для этого способа оплаты';
  end if;

  if v_payment.status = 'paid' then
    return jsonb_build_object(
      'ok', true,
      'replay', true,
      'action', 'confirm_manual_transfer',
      'order_id', v_order.id,
      'payment_id', v_payment.id,
      'payment_status', v_payment.status,
      'order_status', v_order.status,
      'recipient_id', v_recipient_id
    );
  end if;

  if v_payment.status is distinct from 'awaiting_payment' then
    raise exception 'NFCMENU: нельзя подтвердить перевод в статусе %', v_payment.status;
  end if;

  update public.order_payments
  set
    status = 'paid',
    settlement = null,
    paid_at = now(),
    failure_reason = ''
  where id = v_payment.id
    and business_id = v_order.business_id
    and method = 'manual_transfer'
    and status = 'awaiting_payment'
  returning * into v_payment;

  if not found then
    -- Гонка: параллельно уже подтвердили.
    select * into v_payment
    from public.order_payments
    where order_id = v_order.id
      and business_id = v_order.business_id
    order by created_at desc
    limit 1;

    if v_payment.status = 'paid' and v_payment.method = 'manual_transfer' then
      return jsonb_build_object(
        'ok', true,
        'replay', true,
        'action', 'confirm_manual_transfer',
        'order_id', v_order.id,
        'payment_id', v_payment.id,
        'payment_status', v_payment.status,
        'order_status', v_order.status,
        'recipient_id', v_recipient_id
      );
    end if;

    raise exception 'NFCMENU: не удалось подтвердить перевод';
  end if;

  -- orders.status не меняем.
  return jsonb_build_object(
    'ok', true,
    'replay', false,
    'action', 'confirm_manual_transfer',
    'order_id', v_order.id,
    'payment_id', v_payment.id,
    'payment_status', v_payment.status,
    'order_status', v_order.status,
    'recipient_id', v_recipient_id
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Кассир: принять заказ (только orders.status new → accepted).
-- ---------------------------------------------------------------------------
create or replace function public.cashier_accept_order(
  p_order_id uuid,
  p_channel text,
  p_external_chat_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_order public.orders%rowtype;
  v_recipient_id uuid;
begin
  if p_order_id is null then
    raise exception 'NFCMENU: не указан заказ';
  end if;

  select *
    into v_order
  from public.orders o
  where o.id = p_order_id
  for update;

  if not found then
    raise exception 'NFCMENU: заказ не найден';
  end if;

  v_recipient_id := public.assert_active_cashier_recipient(
    v_order.business_id,
    p_channel,
    p_external_chat_id
  );

  if v_order.status = 'accepted' then
    return jsonb_build_object(
      'ok', true,
      'replay', true,
      'action', 'accept_order',
      'order_id', v_order.id,
      'order_status', v_order.status,
      'recipient_id', v_recipient_id
    );
  end if;

  if v_order.status = 'done' then
    return jsonb_build_object(
      'ok', true,
      'replay', true,
      'action', 'accept_order',
      'order_id', v_order.id,
      'order_status', v_order.status,
      'recipient_id', v_recipient_id
    );
  end if;

  if v_order.status is distinct from 'new' then
    raise exception 'NFCMENU: нельзя принять заказ в статусе %', v_order.status;
  end if;

  update public.orders
  set status = 'accepted'
  where id = v_order.id
    and business_id = v_order.business_id
    and status = 'new'
  returning * into v_order;

  if not found then
    select * into v_order from public.orders where id = p_order_id;
    if v_order.status in ('accepted', 'done') then
      return jsonb_build_object(
        'ok', true,
        'replay', true,
        'action', 'accept_order',
        'order_id', v_order.id,
        'order_status', v_order.status,
        'recipient_id', v_recipient_id
      );
    end if;
    raise exception 'NFCMENU: не удалось принять заказ';
  end if;

  return jsonb_build_object(
    'ok', true,
    'replay', false,
    'action', 'accept_order',
    'order_id', v_order.id,
    'order_status', v_order.status,
    'recipient_id', v_recipient_id
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Кассир: заказ готов (только orders.status accepted → done).
-- ---------------------------------------------------------------------------
create or replace function public.cashier_mark_order_ready(
  p_order_id uuid,
  p_channel text,
  p_external_chat_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_order public.orders%rowtype;
  v_recipient_id uuid;
begin
  if p_order_id is null then
    raise exception 'NFCMENU: не указан заказ';
  end if;

  select *
    into v_order
  from public.orders o
  where o.id = p_order_id
  for update;

  if not found then
    raise exception 'NFCMENU: заказ не найден';
  end if;

  v_recipient_id := public.assert_active_cashier_recipient(
    v_order.business_id,
    p_channel,
    p_external_chat_id
  );

  if v_order.status = 'done' then
    return jsonb_build_object(
      'ok', true,
      'replay', true,
      'action', 'mark_order_ready',
      'order_id', v_order.id,
      'order_status', v_order.status,
      'recipient_id', v_recipient_id
    );
  end if;

  if v_order.status is distinct from 'accepted' then
    raise exception 'NFCMENU: нельзя отметить готовым заказ в статусе %', v_order.status;
  end if;

  update public.orders
  set status = 'done'
  where id = v_order.id
    and business_id = v_order.business_id
    and status = 'accepted'
  returning * into v_order;

  if not found then
    select * into v_order from public.orders where id = p_order_id;
    if v_order.status = 'done' then
      return jsonb_build_object(
        'ok', true,
        'replay', true,
        'action', 'mark_order_ready',
        'order_id', v_order.id,
        'order_status', v_order.status,
        'recipient_id', v_recipient_id
      );
    end if;
    raise exception 'NFCMENU: не удалось отметить заказ готовым';
  end if;

  return jsonb_build_object(
    'ok', true,
    'replay', false,
    'action', 'mark_order_ready',
    'order_id', v_order.id,
    'order_status', v_order.status,
    'recipient_id', v_recipient_id
  );
end;
$$;

revoke all on function public.cashier_confirm_manual_transfer(uuid, text, text)
  from public, anon, authenticated;
revoke all on function public.cashier_accept_order(uuid, text, text)
  from public, anon, authenticated;
revoke all on function public.cashier_mark_order_ready(uuid, text, text)
  from public, anon, authenticated;

grant execute on function public.cashier_confirm_manual_transfer(uuid, text, text)
  to service_role;
grant execute on function public.cashier_accept_order(uuid, text, text)
  to service_role;
grant execute on function public.cashier_mark_order_ready(uuid, text, text)
  to service_role;

-- Owner JWT по-прежнему может confirm_order_payment (61) и UPDATE orders.status —
-- это параллельный кабинетный путь, не мессенджерный обход.

-- ---------------------------------------------------------------------------
-- place_guest_order_idempotent: + p_payment_method (default null = legacy без платежа)
-- ---------------------------------------------------------------------------
drop function if exists public.place_guest_order_idempotent(
  uuid, text, text, text, text, text, text, jsonb, uuid, text, text, integer, integer, text, integer, integer
);

create function public.place_guest_order_idempotent(
  p_business_id uuid,
  p_pickup text,
  p_pickup_time text,
  p_customer_name text,
  p_customer_phone text,
  p_comment text,
  p_channel text,
  p_items jsonb,
  p_idempotency_key uuid,
  p_request_hash text,
  p_rate_bucket_key text default null,
  p_rate_max_requests integer default 8,
  p_rate_window_seconds integer default 60,
  p_venue_rate_bucket_key text default null,
  p_venue_rate_max_requests integer default 40,
  p_venue_rate_window_seconds integer default 60,
  p_payment_method text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_existing public.guest_order_requests%rowtype;
  v_order_id uuid;
  v_hash text := lower(trim(coalesce(p_request_hash, '')));
  v_lock_a integer;
  v_lock_b integer;
  v_allowed boolean;
  v_method text := nullif(lower(trim(coalesce(p_payment_method, ''))), '');
  v_pickup_enabled boolean := true;
  v_transfer_enabled boolean := false;
  v_payment_status text;
begin
  if p_idempotency_key is null then
    raise exception 'Некорректный ключ запроса';
  end if;

  if char_length(v_hash) < 32 or char_length(v_hash) > 128 or v_hash !~ '^[0-9a-f]+$' then
    raise exception 'Некорректный ключ запроса';
  end if;

  if v_method is not null and v_method not in ('on_pickup', 'manual_transfer') then
    raise exception 'Некорректный способ оплаты';
  end if;

  -- online / robokassa через этот путь запрещены явно.
  if v_method is not null and v_method = 'online' then
    raise exception 'Онлайн-оплата через этот путь недоступна';
  end if;

  v_lock_a := hashtext(p_business_id::text);
  v_lock_b := hashtext(p_idempotency_key::text);
  perform pg_advisory_xact_lock(v_lock_a, v_lock_b);

  select *
  into v_existing
  from public.guest_order_requests
  where business_id = p_business_id
    and idempotency_key = p_idempotency_key;

  if found then
    if v_existing.request_hash is distinct from v_hash then
      raise exception 'Ключ запроса уже использован для другого заказа';
    end if;
    return jsonb_build_object(
      'order_id', v_existing.order_id,
      'replay', true
    );
  end if;

  if p_rate_bucket_key is not null and char_length(trim(p_rate_bucket_key)) >= 8 then
    v_allowed := public.consume_guest_order_rate_limit(
      trim(p_rate_bucket_key),
      p_rate_max_requests,
      p_rate_window_seconds
    );
    if v_allowed is not true then
      raise exception 'Слишком много запросов';
    end if;
  end if;

  if p_venue_rate_bucket_key is not null and char_length(trim(p_venue_rate_bucket_key)) >= 8 then
    v_allowed := public.consume_guest_order_rate_limit(
      trim(p_venue_rate_bucket_key),
      p_venue_rate_max_requests,
      p_venue_rate_window_seconds
    );
    if v_allowed is not true then
      raise exception 'Слишком много запросов';
    end if;
  end if;

  -- Проверка настроек способов оплаты (если таблица 60 применена).
  if v_method is not null and to_regclass('public.business_payment_settings') is not null then
    select
      coalesce(s.on_pickup_enabled, true),
      coalesce(s.manual_transfer_enabled, false)
      into v_pickup_enabled, v_transfer_enabled
    from public.business_payment_settings s
    where s.business_id = p_business_id;

    if not found then
      v_pickup_enabled := true;
      v_transfer_enabled := false;
    end if;

    if v_method = 'on_pickup' and v_pickup_enabled is not true then
      raise exception 'Оплата при получении недоступна';
    end if;
    if v_method = 'manual_transfer' and v_transfer_enabled is not true then
      raise exception 'Оплата переводом недоступна';
    end if;
  end if;

  v_order_id := public.place_order(
    p_business_id,
    p_pickup,
    p_pickup_time,
    p_customer_name,
    p_customer_phone,
    p_comment,
    p_channel,
    p_items
  );

  if v_method is not null then
    v_payment_status := case v_method
      when 'manual_transfer' then 'awaiting_payment'
      when 'on_pickup' then 'pending'
    end;

    -- amount/business_id выставит order_payments_align_with_order из orders.
    insert into public.order_payments (
      order_id,
      business_id,
      method,
      status,
      amount,
      currency
    )
    values (
      v_order_id,
      p_business_id,
      v_method,
      v_payment_status,
      0,
      'RUB'
    );
  end if;

  insert into public.guest_order_requests (
    business_id,
    idempotency_key,
    request_hash,
    order_id
  )
  values (
    p_business_id,
    p_idempotency_key,
    v_hash,
    v_order_id
  );

  -- Существующие Telegram-уведомления сохраняем (обратная совместимость).
  if to_regprocedure('public.enqueue_telegram_order_notification(uuid, uuid, text)') is not null then
    perform public.enqueue_telegram_order_notification(p_business_id, v_order_id, 'order_created');
  end if;

  if (hashtext(p_idempotency_key::text) % 20) = 0 then
    perform public.cleanup_guest_order_ephemera(48, 24);
  end if;

  return jsonb_build_object(
    'order_id', v_order_id,
    'replay', false
  );
exception
  when unique_violation then
    select *
    into v_existing
    from public.guest_order_requests
    where business_id = p_business_id
      and idempotency_key = p_idempotency_key;

    if not found then
      raise;
    end if;

    if v_existing.request_hash is distinct from v_hash then
      raise exception 'Ключ запроса уже использован для другого заказа';
    end if;

    return jsonb_build_object(
      'order_id', v_existing.order_id,
      'replay', true
    );
end;
$$;

revoke all on function public.place_guest_order_idempotent(
  uuid, text, text, text, text, text, text, jsonb, uuid, text,
  text, integer, integer, text, integer, integer, text
) from public, anon, authenticated;

grant execute on function public.place_guest_order_idempotent(
  uuid, text, text, text, text, text, text, jsonb, uuid, text,
  text, integer, integer, text, integer, integer, text
) to service_role;

-- ПРОВЕРКА (без создания заказов / без вызова cashier RPC с побочными эффектами)
select
  '64-guest-order-payment-cashier-actions' as migration,
  to_regprocedure(
    'public.place_guest_order_idempotent(uuid,text,text,text,text,text,text,jsonb,uuid,text,text,integer,integer,text,integer,integer,text)'
  ) is not null as place_guest_with_payment_method_ok,
  to_regprocedure('public.cashier_confirm_manual_transfer(uuid,text,text)') is not null
    as cashier_confirm_transfer_ok,
  to_regprocedure('public.cashier_accept_order(uuid,text,text)') is not null
    as cashier_accept_ok,
  to_regprocedure('public.cashier_mark_order_ready(uuid,text,text)') is not null
    as cashier_ready_ok,
  to_regprocedure('public.assert_active_cashier_recipient(uuid,text,text)') is not null
    as assert_recipient_ok,
  has_function_privilege(
    'anon', 'public.cashier_confirm_manual_transfer(uuid,text,text)', 'execute'
  ) as anon_confirm_should_be_false,
  has_function_privilege(
    'authenticated', 'public.cashier_confirm_manual_transfer(uuid,text,text)', 'execute'
  ) as auth_confirm_should_be_false,
  has_function_privilege(
    'service_role', 'public.cashier_confirm_manual_transfer(uuid,text,text)', 'execute'
  ) as service_confirm_ok,
  has_function_privilege(
    'service_role', 'public.cashier_accept_order(uuid,text,text)', 'execute'
  ) as service_accept_ok,
  has_function_privilege(
    'service_role', 'public.cashier_mark_order_ready(uuid,text,text)', 'execute'
  ) as service_ready_ok,
  has_function_privilege(
    'authenticated',
    'public.confirm_order_payment(uuid, text)',
    'execute'
  ) as owner_confirm_order_payment_still_ok;

COMMIT;
