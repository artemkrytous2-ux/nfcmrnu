-- NFCMENU safe-migrations / 76: Auth-кассир «КАССА» — действия со статусами заказов
-- Аддитивно. Не применять на Production без согласования.
-- Зависит от: orders, 75 (assert_active_cashier_account), семантика переходов как в 64/73.
-- НЕ меняет Telegram RPC (cashier_* с channel/chat). НЕ меняет DDL orders/order_items.
--
-- Переходы (как Telegram 73):
--   accept:      new → accepted; replay если already accepted|done|issued
--   mark_ready:  accepted → done;    replay если already done|issued
--   mark_issued: done → issued;      replay если already issued
-- Отмена кассиром / confirm_payment — вне этой миграции.

do $$
begin
  if to_regclass('public.orders') is null then
    raise exception 'NFCMENU 76: нет public.orders — стоп';
  end if;
  if to_regclass('public.cashier_accounts') is null then
    raise exception 'NFCMENU 76: нет cashier_accounts — сначала 75';
  end if;
  if to_regprocedure('public.assert_active_cashier_account()') is null then
    raise exception 'NFCMENU 76: нет assert_active_cashier_account() — сначала 75';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'NFCMENU 76: нет роли service_role — стоп';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- accept: new → accepted
-- ---------------------------------------------------------------------------
create or replace function public.cashier_auth_accept_order(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_ctx record;
  v_order public.orders%rowtype;
begin
  if p_order_id is null then
    raise exception 'NFCMENU 76: не указан заказ';
  end if;

  select * into v_ctx from public.assert_active_cashier_account();

  select *
    into v_order
  from public.orders o
  where o.id = p_order_id
    and o.business_id = v_ctx.business_id
  for update;

  if not found then
    raise exception 'NFCMENU 76: заказ не найден';
  end if;

  if v_order.status = 'accepted' then
    return jsonb_build_object(
      'ok', true,
      'replay', true,
      'action', 'accept',
      'order_id', v_order.id,
      'order_status', v_order.status,
      'cashier_id', v_ctx.cashier_id,
      'business_id', v_ctx.business_id
    );
  end if;

  if v_order.status in ('done', 'issued') then
    return jsonb_build_object(
      'ok', true,
      'replay', true,
      'action', 'accept',
      'order_id', v_order.id,
      'order_status', v_order.status,
      'cashier_id', v_ctx.cashier_id,
      'business_id', v_ctx.business_id
    );
  end if;

  if v_order.status is distinct from 'new' then
    raise exception 'NFCMENU 76: нельзя принять заказ в статусе %', v_order.status;
  end if;

  update public.orders
  set status = 'accepted'
  where id = v_order.id
    and business_id = v_ctx.business_id
    and status = 'new'
  returning * into v_order;

  if not found then
    select * into v_order
    from public.orders
    where id = p_order_id
      and business_id = v_ctx.business_id;
    if found and v_order.status in ('accepted', 'done', 'issued') then
      return jsonb_build_object(
        'ok', true,
        'replay', true,
        'action', 'accept',
        'order_id', v_order.id,
        'order_status', v_order.status,
        'cashier_id', v_ctx.cashier_id,
        'business_id', v_ctx.business_id
      );
    end if;
    raise exception 'NFCMENU 76: не удалось принять заказ';
  end if;

  return jsonb_build_object(
    'ok', true,
    'replay', false,
    'action', 'accept',
    'order_id', v_order.id,
    'order_status', v_order.status,
    'cashier_id', v_ctx.cashier_id,
    'business_id', v_ctx.business_id
  );
end;
$$;

comment on function public.cashier_auth_accept_order(uuid) is
  'NFCMENU 76: Auth-кассир new→accepted. assert_active_cashier_account + business_id lock. Не Telegram.';

-- ---------------------------------------------------------------------------
-- mark_ready: accepted → done
-- ---------------------------------------------------------------------------
create or replace function public.cashier_auth_mark_order_ready(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_ctx record;
  v_order public.orders%rowtype;
begin
  if p_order_id is null then
    raise exception 'NFCMENU 76: не указан заказ';
  end if;

  select * into v_ctx from public.assert_active_cashier_account();

  select *
    into v_order
  from public.orders o
  where o.id = p_order_id
    and o.business_id = v_ctx.business_id
  for update;

  if not found then
    raise exception 'NFCMENU 76: заказ не найден';
  end if;

  if v_order.status in ('done', 'issued') then
    return jsonb_build_object(
      'ok', true,
      'replay', true,
      'action', 'mark_ready',
      'order_id', v_order.id,
      'order_status', v_order.status,
      'cashier_id', v_ctx.cashier_id,
      'business_id', v_ctx.business_id
    );
  end if;

  if v_order.status is distinct from 'accepted' then
    raise exception 'NFCMENU 76: нельзя отметить готовым заказ в статусе %', v_order.status;
  end if;

  update public.orders
  set status = 'done'
  where id = v_order.id
    and business_id = v_ctx.business_id
    and status = 'accepted'
  returning * into v_order;

  if not found then
    select * into v_order
    from public.orders
    where id = p_order_id
      and business_id = v_ctx.business_id;
    if found and v_order.status in ('done', 'issued') then
      return jsonb_build_object(
        'ok', true,
        'replay', true,
        'action', 'mark_ready',
        'order_id', v_order.id,
        'order_status', v_order.status,
        'cashier_id', v_ctx.cashier_id,
        'business_id', v_ctx.business_id
      );
    end if;
    raise exception 'NFCMENU 76: не удалось отметить заказ готовым';
  end if;

  return jsonb_build_object(
    'ok', true,
    'replay', false,
    'action', 'mark_ready',
    'order_id', v_order.id,
    'order_status', v_order.status,
    'cashier_id', v_ctx.cashier_id,
    'business_id', v_ctx.business_id
  );
end;
$$;

comment on function public.cashier_auth_mark_order_ready(uuid) is
  'NFCMENU 76: Auth-кассир accepted→done. assert_active_cashier_account + business_id lock.';

-- ---------------------------------------------------------------------------
-- mark_issued: done → issued
-- ---------------------------------------------------------------------------
create or replace function public.cashier_auth_mark_order_issued(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_ctx record;
  v_order public.orders%rowtype;
begin
  if p_order_id is null then
    raise exception 'NFCMENU 76: не указан заказ';
  end if;

  select * into v_ctx from public.assert_active_cashier_account();

  select *
    into v_order
  from public.orders o
  where o.id = p_order_id
    and o.business_id = v_ctx.business_id
  for update;

  if not found then
    raise exception 'NFCMENU 76: заказ не найден';
  end if;

  if v_order.status = 'issued' then
    return jsonb_build_object(
      'ok', true,
      'replay', true,
      'action', 'mark_issued',
      'order_id', v_order.id,
      'order_status', v_order.status,
      'cashier_id', v_ctx.cashier_id,
      'business_id', v_ctx.business_id
    );
  end if;

  if v_order.status is distinct from 'done' then
    raise exception 'NFCMENU 76: нельзя отметить выданным заказ в статусе %', v_order.status;
  end if;

  update public.orders
  set status = 'issued'
  where id = v_order.id
    and business_id = v_ctx.business_id
    and status = 'done'
  returning * into v_order;

  if not found then
    select * into v_order
    from public.orders
    where id = p_order_id
      and business_id = v_ctx.business_id;
    if found and v_order.status = 'issued' then
      return jsonb_build_object(
        'ok', true,
        'replay', true,
        'action', 'mark_issued',
        'order_id', v_order.id,
        'order_status', v_order.status,
        'cashier_id', v_ctx.cashier_id,
        'business_id', v_ctx.business_id
      );
    end if;
    raise exception 'NFCMENU 76: не удалось отметить заказ выданным';
  end if;

  return jsonb_build_object(
    'ok', true,
    'replay', false,
    'action', 'mark_issued',
    'order_id', v_order.id,
    'order_status', v_order.status,
    'cashier_id', v_ctx.cashier_id,
    'business_id', v_ctx.business_id
  );
end;
$$;

comment on function public.cashier_auth_mark_order_issued(uuid) is
  'NFCMENU 76: Auth-кассир done→issued. assert_active_cashier_account + business_id lock.';

revoke all on function public.cashier_auth_accept_order(uuid)
  from public, anon;
revoke all on function public.cashier_auth_mark_order_ready(uuid)
  from public, anon;
revoke all on function public.cashier_auth_mark_order_issued(uuid)
  from public, anon;

grant execute on function public.cashier_auth_accept_order(uuid)
  to authenticated;
grant execute on function public.cashier_auth_mark_order_ready(uuid)
  to authenticated;
grant execute on function public.cashier_auth_mark_order_issued(uuid)
  to authenticated;

-- ПРОВЕРКА
select
  '76-cashier-auth-order-actions' as migration,
  to_regprocedure('public.cashier_auth_accept_order(uuid)') is not null as accept_ok,
  to_regprocedure('public.cashier_auth_mark_order_ready(uuid)') is not null as ready_ok,
  to_regprocedure('public.cashier_auth_mark_order_issued(uuid)') is not null as issued_ok,
  has_function_privilege(
    'authenticated',
    'public.cashier_auth_accept_order(uuid)',
    'execute'
  ) as authenticated_accept_ok,
  has_function_privilege(
    'anon',
    'public.cashier_auth_accept_order(uuid)',
    'execute'
  ) as anon_accept_should_be_false;
