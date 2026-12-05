-- NFCMENU safe-migrations / 70: guest cancel order (30s window) + Telegram cancel outbox
-- Аддитивно. Не применять на Production без согласования.
-- Зависит от: 59 outbox, 64 cashier actions / payments, 67 enqueue+kick (рекомендуется).
-- Не добавляет колонок в orders. Не трогает Robokassa.

do $$
begin
  if to_regclass('public.orders') is null then
    raise exception 'NFCMENU 70: нет public.orders';
  end if;
  if to_regclass('public.guest_order_requests') is null then
    raise exception 'NFCMENU 70: нет public.guest_order_requests — сначала 55';
  end if;
  if to_regclass('public.telegram_order_notification_outbox') is null then
    raise exception 'NFCMENU 70: нет telegram_order_notification_outbox — сначала 59';
  end if;
  if to_regprocedure('public.enqueue_telegram_order_notification(uuid, uuid, text)') is null then
    raise exception 'NFCMENU 70: нет enqueue_telegram_order_notification — сначала 59/67';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1) Outbox event_type: + order_cancelled_by_guest
-- ---------------------------------------------------------------------------
do $$
declare
  v_conname text;
begin
  select c.conname
    into v_conname
  from pg_constraint c
  join pg_class t on t.oid = c.conrelid
  join pg_namespace n on n.oid = t.relnamespace
  where n.nspname = 'public'
    and t.relname = 'telegram_order_notification_outbox'
    and c.contype = 'c'
    and pg_get_constraintdef(c.oid) ilike '%event_type%'
  order by c.conname
  limit 1;

  if v_conname is not null then
    execute format(
      'alter table public.telegram_order_notification_outbox drop constraint %I',
      v_conname
    );
  end if;

  alter table public.telegram_order_notification_outbox
    drop constraint if exists telegram_order_notification_outbox_event_type_check;

  alter table public.telegram_order_notification_outbox
    add constraint telegram_order_notification_outbox_event_type_check
    check (event_type in ('order_created', 'order_cancelled_by_guest'));
end $$;

comment on constraint telegram_order_notification_outbox_event_type_check
  on public.telegram_order_notification_outbox is
  'NFCMENU 70: order_created | order_cancelled_by_guest';

-- ---------------------------------------------------------------------------
-- 2) enqueue: разрешить оба event type (+ kick как в 67)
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
  if v_event not in ('order_created', 'order_cancelled_by_guest') then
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

  if v_count > 0 and to_regprocedure('public.kick_telegram_order_notification_worker()') is not null then
    perform public.kick_telegram_order_notification_worker();
  end if;

  if p_order_id is not null
     and (hashtext(p_order_id::text) % 40) = 0
     and to_regprocedure('public.cleanup_telegram_order_notification_outbox(integer, integer, integer)') is not null then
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
-- 3) guest_cancel_order — атомарная отмена гостем (30 с, только new, не paid)
-- ---------------------------------------------------------------------------
create or replace function public.guest_cancel_order(
  p_business_id uuid,
  p_order_id uuid,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_key text := lower(trim(coalesce(p_idempotency_key, '')));
  v_order public.orders%rowtype;
  v_req_order_id uuid;
  v_payment public.order_payments%rowtype;
  v_window interval := interval '30 seconds';
  v_enqueued integer := 0;
  v_superseded integer := 0;
begin
  if p_business_id is null or p_order_id is null or v_key = '' then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  -- Capability: guest_order_requests must bind key → this order for this business.
  select r.order_id
    into v_req_order_id
  from public.guest_order_requests r
  where r.business_id = p_business_id
    and r.idempotency_key = v_key;

  if v_req_order_id is null or v_req_order_id is distinct from p_order_id then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  select *
    into v_order
  from public.orders o
  where o.id = p_order_id
    and o.business_id = p_business_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  -- Idempotent replay: already cancelled by guest (or otherwise) — no re-notify.
  if v_order.status = 'cancelled' then
    return jsonb_build_object(
      'ok', true,
      'replay', true,
      'action', 'guest_cancel_order',
      'order_id', v_order.id,
      'order_status', v_order.status,
      'created_at', v_order.created_at,
      'cancel_available_until', v_order.created_at + v_window
    );
  end if;

  if v_order.status is distinct from 'new' then
    return jsonb_build_object(
      'ok', false,
      'code', 'not_cancellable',
      'order_status', v_order.status,
      'created_at', v_order.created_at,
      'cancel_available_until', v_order.created_at + v_window
    );
  end if;

  if v_order.created_at is null or v_order.created_at + v_window <= v_now then
    return jsonb_build_object(
      'ok', false,
      'code', 'window_expired',
      'order_status', v_order.status,
      'created_at', v_order.created_at,
      'cancel_available_until', v_order.created_at + v_window
    );
  end if;

  -- Latest payment (if any): paid / online block guest cancel.
  select *
    into v_payment
  from public.order_payments p
  where p.order_id = v_order.id
    and p.business_id = v_order.business_id
  order by p.created_at desc
  for update
  limit 1;

  if found then
    if v_payment.method = 'online' then
      return jsonb_build_object(
        'ok', false,
        'code', 'online_not_supported',
        'order_status', v_order.status,
        'payment_status', v_payment.status,
        'created_at', v_order.created_at,
        'cancel_available_until', v_order.created_at + v_window
      );
    end if;
    if v_payment.status = 'paid' then
      return jsonb_build_object(
        'ok', false,
        'code', 'already_paid',
        'order_status', v_order.status,
        'payment_status', v_payment.status,
        'created_at', v_order.created_at,
        'cancel_available_until', v_order.created_at + v_window
      );
    end if;
  end if;

  update public.orders
  set status = 'cancelled'
  where id = v_order.id
    and business_id = v_order.business_id
    and status = 'new'
    and created_at + v_window > v_now
  returning * into v_order;

  if not found then
    -- Race with accept / clock edge: re-read.
    select * into v_order
    from public.orders
    where id = p_order_id
      and business_id = p_business_id;

    if v_order.status = 'cancelled' then
      return jsonb_build_object(
        'ok', true,
        'replay', true,
        'action', 'guest_cancel_order',
        'order_id', v_order.id,
        'order_status', v_order.status,
        'created_at', v_order.created_at,
        'cancel_available_until', v_order.created_at + v_window
      );
    end if;

    return jsonb_build_object(
      'ok', false,
      'code', 'not_cancellable',
      'order_status', coalesce(v_order.status, 'unknown'),
      'created_at', v_order.created_at,
      'cancel_available_until', case
        when v_order.created_at is null then null
        else v_order.created_at + v_window
      end
    );
  end if;

  -- Soft-cancel unpaid on_pickup / manual_transfer rows.
  update public.order_payments p
  set
    status = 'cancelled',
    failure_reason = coalesce(nullif(trim(p.failure_reason), ''), 'guest_cancel')
  where p.order_id = v_order.id
    and p.business_id = v_order.business_id
    and p.method in ('on_pickup', 'manual_transfer')
    and p.status in ('pending', 'awaiting_payment');

  -- Drop pending/processing "new order" Telegram jobs so cashiers never get a late create.
  update public.telegram_order_notification_outbox q
  set
    status = 'failed',
    last_error = 'superseded_by_guest_cancel',
    claim_token = null,
    processing_started_at = null,
    next_attempt_at = v_now,
    updated_at = v_now
  where q.order_id = v_order.id
    and q.business_id = v_order.business_id
    and q.event_type = 'order_created'
    and q.status in ('pending', 'processing');

  get diagnostics v_superseded = row_count;

  v_enqueued := public.enqueue_telegram_order_notification(
    v_order.business_id,
    v_order.id,
    'order_cancelled_by_guest'
  );

  return jsonb_build_object(
    'ok', true,
    'replay', false,
    'action', 'guest_cancel_order',
    'order_id', v_order.id,
    'order_status', v_order.status,
    'created_at', v_order.created_at,
    'cancel_available_until', v_order.created_at + v_window,
    'telegram_enqueued', v_enqueued,
    'telegram_create_superseded', v_superseded
  );
end;
$$;

revoke all on function public.guest_cancel_order(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.guest_cancel_order(uuid, uuid, text)
  to service_role;

comment on function public.guest_cancel_order(uuid, uuid, text) is
  'NFCMENU 70: guest cancel within 30s of orders.created_at while status=new and unpaid; enqueues order_cancelled_by_guest; supersedes pending order_created outbox.';

-- ---------------------------------------------------------------------------
-- READ-ONLY asserts
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.guest_cancel_order(uuid, uuid, text)') is null then
    raise exception 'NFCMENU 70: нет guest_cancel_order';
  end if;
end;
$$;

select
  to_regprocedure('public.guest_cancel_order(uuid, uuid, text)') is not null as guest_cancel_ok,
  to_regprocedure('public.enqueue_telegram_order_notification(uuid, uuid, text)') is not null as enqueue_ok;
