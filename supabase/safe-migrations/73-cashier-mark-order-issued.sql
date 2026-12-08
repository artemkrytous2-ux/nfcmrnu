-- NFCMENU safe-migrations / 73: cashier «Заказ выдан» (orders.status done → issued)
--
-- Добавляет статус issued и RPC cashier_mark_order_issued.
-- Идемпотентно: повторный вызов при status=issued → ok + replay.
-- Не удаляет заказы. Не меняет Web Push / outbox.
-- Применять вручную в Supabase SQL Editor после ревью.
--
-- Зависит от: orders, 64 (assert_active_cashier_recipient, cashier_*).

BEGIN;

do $$
begin
  if to_regclass('public.orders') is null then
    raise exception 'NFCMENU 73: нет public.orders';
  end if;
  if to_regprocedure('public.assert_active_cashier_recipient(uuid,text,text)') is null then
    raise exception 'NFCMENU 73: нет assert_active_cashier_recipient — сначала 64';
  end if;
end $$;

-- Расширяем допустимые статусы заказа.
alter table public.orders drop constraint if exists orders_status_check;

alter table public.orders
  add constraint orders_status_check
  check (status in ('new', 'accepted', 'done', 'issued', 'cancelled'));

-- Owner UPDATE policy: разрешить issued наряду с прежними статусами.
drop policy if exists "Owner updates own order status" on public.orders;

create policy "Owner updates own order status"
on public.orders for update
to authenticated
using (business_id = public.current_business_id())
with check (
  business_id = public.current_business_id()
  and status in ('new', 'accepted', 'done', 'issued', 'cancelled')
);

-- ---------------------------------------------------------------------------
-- Кассир: заказ выдан клиенту (только orders.status done → issued).
-- ---------------------------------------------------------------------------
create or replace function public.cashier_mark_order_issued(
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

  if v_order.status = 'issued' then
    return jsonb_build_object(
      'ok', true,
      'replay', true,
      'action', 'mark_order_issued',
      'order_id', v_order.id,
      'order_status', v_order.status,
      'recipient_id', v_recipient_id
    );
  end if;

  if v_order.status is distinct from 'done' then
    raise exception 'NFCMENU: нельзя отметить выданным заказ в статусе %', v_order.status;
  end if;

  update public.orders
  set status = 'issued'
  where id = v_order.id
    and business_id = v_order.business_id
    and status = 'done'
  returning * into v_order;

  if not found then
    select * into v_order from public.orders where id = p_order_id;
    if v_order.status = 'issued' then
      return jsonb_build_object(
        'ok', true,
        'replay', true,
        'action', 'mark_order_issued',
        'order_id', v_order.id,
        'order_status', v_order.status,
        'recipient_id', v_recipient_id
      );
    end if;
    raise exception 'NFCMENU: не удалось отметить заказ выданным';
  end if;

  return jsonb_build_object(
    'ok', true,
    'replay', false,
    'action', 'mark_order_issued',
    'order_id', v_order.id,
    'order_status', v_order.status,
    'recipient_id', v_recipient_id
  );
end;
$$;

revoke all on function public.cashier_mark_order_issued(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.cashier_mark_order_issued(uuid, text, text)
  to service_role;

-- Accept / ready: issued считаем конечным (replay), без отката статуса.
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

  if v_order.status in ('done', 'issued') then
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
    if v_order.status in ('accepted', 'done', 'issued') then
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

  if v_order.status in ('done', 'issued') then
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
    if v_order.status in ('done', 'issued') then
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

select
  '73-cashier-mark-order-issued' as migration,
  to_regprocedure('public.cashier_mark_order_issued(uuid,text,text)') is not null
    as cashier_issued_ok,
  has_function_privilege(
    'service_role', 'public.cashier_mark_order_issued(uuid,text,text)', 'execute'
  ) as service_issued_ok,
  has_function_privilege(
    'anon', 'public.cashier_mark_order_issued(uuid,text,text)', 'execute'
  ) as anon_issued_should_be_false;

COMMIT;
