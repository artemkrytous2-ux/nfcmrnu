-- NFCMENU safe-migrations / 66-place-order-decouple-client-messengers
-- Цель: создание заказа не зависит от клиентских telegram_enabled / max_enabled.
--
--  1) orders.channel допускает служебное значение 'none'
--     (нет клиентского мессенджера; уведомления владельцу — отдельно через recipients).
--  2) place_order: убраны проверки telegram_enabled / max_enabled;
--     p_channel ∈ ('telegram','max','none').
--
-- Не меняет: 65, order_payments, cashier_*, outbox, enqueue_telegram (по-прежнему
-- ставит jobs только active telegram recipients — независимо от клиентских флагов).
-- Не добавляет MAX-бот / MAX-outbox.
-- Повторный запуск: безопасен (drop constraint if exists + create or replace).

BEGIN;

do $$
begin
  if to_regclass('public.orders') is null then
    raise exception 'NFCMENU 66: нет public.orders — стоп';
  end if;
  if to_regprocedure(
    'public.place_order(uuid, text, text, text, text, text, text, jsonb)'
  ) is null then
    raise exception 'NFCMENU 66: нет public.place_order(...) — стоп';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1) CHECK orders.channel: + 'none'
-- Имя constraint в живых БД может отличаться (inline check без имени → pg генерирует).
-- ---------------------------------------------------------------------------
do $$
declare
  v_conname text;
begin
  for v_conname in
    select c.conname
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = 'orders'
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%channel%'
      and pg_get_constraintdef(c.oid) ilike '%telegram%'
  loop
    execute format('alter table public.orders drop constraint %I', v_conname);
  end loop;

  if not exists (
    select 1 from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = 'orders'
      and c.conname = 'orders_channel_check'
  ) then
    alter table public.orders
      add constraint orders_channel_check
      check (channel in ('telegram', 'max', 'none'));
  end if;
end $$;

comment on column public.orders.channel is
  'Служебная метка: telegram|max = клиентский мессенджер доступен; none = клиентские мессенджеры выключены. Не определяет outbox-уведомления владельцу.';

-- ---------------------------------------------------------------------------
-- 2) place_order: без гейта по telegram_enabled / max_enabled; channel + none
-- Сигнатура и тело (кроме channel-проверок) совместимы с schema.sql / 55.
-- Grants: как после 55 — только service_role.
-- ---------------------------------------------------------------------------
create or replace function public.place_order(
  p_business_id uuid,
  p_pickup text,
  p_pickup_time text,
  p_customer_name text,
  p_customer_phone text,
  p_comment text,
  p_channel text,
  p_items jsonb
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_business public.businesses%rowtype;
  v_item jsonb;
  v_product public.products%rowtype;
  v_product_id uuid;
  v_product_key text;
  v_quantity integer;
  v_accumulated integer;
  v_line_total bigint;
  v_total bigint := 0;
  v_saved_total bigint;
  v_order_id uuid;
  v_quantities jsonb := '{}'::jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_phone text := trim(coalesce(p_customer_phone, ''));
  v_name text := trim(coalesce(p_customer_name, ''));
  v_comment text := coalesce(p_comment, '');
  v_pickup_time text := nullif(trim(coalesce(p_pickup_time, '')), '');
  v_channel text := lower(trim(coalesce(p_channel, '')));
begin
  if p_pickup not in ('now', 'soon', 'time') then
    raise exception 'Неверное время получения';
  end if;

  if p_pickup = 'time' and v_pickup_time is null then
    raise exception 'Укажите время';
  end if;

  if v_pickup_time is not null and char_length(v_pickup_time) > 40 then
    raise exception 'Укажите время';
  end if;

  if char_length(v_name) < 2 then
    raise exception 'Укажите имя';
  end if;

  if char_length(v_phone) < 11
     or char_length(v_phone) > 20
     or char_length(regexp_replace(v_phone, '\D', '', 'g')) < 11 then
    raise exception 'Укажите телефон';
  end if;

  if char_length(v_comment) > 500 then
    raise exception 'Слишком длинный комментарий';
  end if;

  -- Клиентские telegram_enabled / max_enabled здесь НЕ проверяются.
  if v_channel not in ('telegram', 'max', 'none') then
    raise exception 'Неизвестный способ связи';
  end if;

  if jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) < 1
     or jsonb_array_length(p_items) > 30 then
    raise exception 'В заказе должно быть от 1 до 30 позиций';
  end if;

  for v_item in
    select value
    from jsonb_array_elements(p_items)
  loop
    if jsonb_typeof(v_item) <> 'object'
       or v_item->>'product_id' is null
       or lower(v_item->>'product_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'Товар недоступен';
    end if;

    if jsonb_typeof(v_item->'quantity') <> 'number'
       or v_item->>'quantity' !~ '^[1-9][0-9]?$' then
      raise exception 'Неверное количество';
    end if;

    v_product_id := lower(v_item->>'product_id')::uuid;
    v_quantity := (v_item->>'quantity')::integer;
    v_accumulated := coalesce((v_quantities ->> v_product_id::text)::integer, 0);

    if v_accumulated > 99 - v_quantity then
      raise exception 'Неверное количество';
    end if;

    v_quantities := v_quantities || jsonb_build_object(v_product_id::text, v_accumulated + v_quantity);
  end loop;

  if v_quantities = '{}'::jsonb then
    raise exception 'В заказе должно быть от 1 до 30 позиций';
  end if;

  select * into v_business
  from public.businesses
  where id = p_business_id
    and is_published
  for share;

  if not found then
    raise exception 'Заведение не найдено';
  end if;

  for v_product_key in
    select item.key
    from jsonb_each(v_quantities) as item
    order by item.key
  loop
    v_product_id := v_product_key::uuid;
    v_quantity := (v_quantities ->> v_product_key)::integer;

    select * into v_product
    from public.products
    where id = v_product_id
      and business_id = v_business.id
      and is_visible
    for update;

    if not found then
      raise exception 'Товар недоступен';
    end if;

    v_line_total := v_product.price::bigint * v_quantity::bigint;

    if v_line_total > 2147483647 or v_total > 2147483647 - v_line_total then
      raise exception 'Слишком большая сумма заказа';
    end if;

    v_total := v_total + v_line_total;
    v_lines := v_lines || jsonb_build_array(
      jsonb_build_object(
        'product_id', v_product.id,
        'product_name', v_product.name,
        'unit_price', v_product.price,
        'quantity', v_quantity
      )
    );
  end loop;

  insert into public.orders (
    business_id, pickup, pickup_time, customer_name, customer_phone,
    comment, channel, total
  )
  values (
    v_business.id,
    p_pickup,
    case when p_pickup = 'time' then v_pickup_time else null end,
    left(v_name, 80),
    v_phone,
    v_comment,
    v_channel,
    v_total::integer
  )
  returning id into v_order_id;

  insert into public.order_items (order_id, product_id, product_name, unit_price, quantity)
  select
    v_order_id,
    (line->>'product_id')::uuid,
    line->>'product_name',
    (line->>'unit_price')::integer,
    (line->>'quantity')::integer
  from jsonb_array_elements(v_lines) as line;

  select coalesce(sum(line_total)::bigint, 0)
  into v_saved_total
  from public.order_items
  where order_id = v_order_id;

  if v_saved_total is distinct from v_total then
    raise exception 'Сумма заказа не совпадает с позициями';
  end if;

  return v_order_id;
end;
$$;

revoke all on function public.place_order(uuid, text, text, text, text, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.place_order(uuid, text, text, text, text, text, text, jsonb)
  to service_role;

-- ПРОВЕРКА
select
  '66-place-order-decouple-client-messengers' as migration,
  exists (
    select 1 from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = 'orders'
      and c.conname = 'orders_channel_check'
      and pg_get_constraintdef(c.oid) ilike '%none%'
  ) as channel_none_ok,
  to_regprocedure(
    'public.place_order(uuid, text, text, text, text, text, text, jsonb)'
  ) is not null as place_order_ok,
  has_function_privilege(
    'service_role',
    'public.place_order(uuid, text, text, text, text, text, text, jsonb)',
    'execute'
  ) as service_exec_ok,
  has_function_privilege(
    'anon',
    'public.place_order(uuid, text, text, text, text, text, text, jsonb)',
    'execute'
  ) as anon_exec_should_be_false;

COMMIT;
