-- NFCMENU safe-migrations / 61-order-payments
-- Аддитивно: UNIQUE (orders.id, business_id) + таблица order_payments + RLS + RPC confirm.
-- Не меняет колонки orders/order_items, place_order, Telegram outbox, business_payment_settings, schema.sql.
-- Старые заказы без строк в order_payments продолжают работать.
-- Повторный запуск: IF NOT EXISTS / drop policy|trigger|function if exists.

BEGIN;

do $$
begin
  if to_regclass('public.businesses') is null then
    raise exception 'NFCMENU 61: нет public.businesses — стоп';
  end if;

  if to_regclass('public.orders') is null then
    raise exception 'NFCMENU 61: нет public.orders — стоп';
  end if;

  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'orders'
      and column_name = 'total'
      and data_type = 'integer'
  ) then
    raise exception 'NFCMENU 61: нужна public.orders.total integer — стоп';
  end if;

  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'orders'
      and column_name = 'business_id'
      and is_nullable = 'NO'
  ) then
    raise exception 'NFCMENU 61: нужна public.orders.business_id NOT NULL — стоп';
  end if;

  if exists (
    select 1 from public.orders where business_id is null
  ) then
    raise exception 'NFCMENU 61: есть orders.business_id IS NULL — стоп';
  end if;

  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'businesses'
      and column_name = 'is_blocked'
      and data_type = 'boolean'
  ) then
    raise exception 'NFCMENU 61: нет businesses.is_blocked boolean — стоп';
  end if;

  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'businesses'
      and column_name = 'is_archived'
      and data_type = 'boolean'
  ) then
    raise exception 'NFCMENU 61: нет businesses.is_archived boolean — сначала 25-add-is-archived.sql';
  end if;

  if not exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    join pg_type t on t.oid = p.prorettype
    where n.nspname = 'public'
      and p.proname = 'current_business_id'
      and p.pronargs = 0
      and t.typname = 'uuid'
  ) then
    raise exception
      'NFCMENU 61: нужна public.current_business_id() без аргументов, returns uuid — стоп';
  end if;
end $$;

create unique index if not exists orders_id_business_id_key
  on public.orders (id, business_id);

create table if not exists public.order_payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null,
  business_id uuid not null references public.businesses (id) on delete restrict,
  method text not null
    constraint order_payments_method_check
    check (method in ('on_pickup', 'manual_transfer', 'online')),
  rail text
    constraint order_payments_rail_check
    check (rail is null or rail in ('sbp')),
  provider text
    constraint order_payments_provider_check
    check (
      provider is null
      or provider in ('yookassa', 'robokassa')
    ),
  status text not null default 'pending'
    constraint order_payments_status_check
    check (status in (
      'pending',
      'awaiting_payment',
      'paid',
      'failed',
      'cancelled',
      'refunded'
    )),
  amount integer not null
    constraint order_payments_amount_nonnegative check (amount >= 0),
  currency text not null default 'RUB'
    constraint order_payments_currency_check check (char_length(currency) = 3),
  settlement text
    constraint order_payments_settlement_check
    check (
      settlement is null
      or settlement in ('cash', 'card_terminal', 'unspecified')
    ),
  provider_payment_id text not null default '',
  confirmation_url text not null default ''
    constraint order_payments_confirmation_url_length
    check (char_length(confirmation_url) <= 2000),
  failure_reason text not null default ''
    constraint order_payments_failure_reason_length
    check (char_length(failure_reason) <= 500),
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint order_payments_order_business_fkey
    foreign key (order_id, business_id)
    references public.orders (id, business_id)
    on delete cascade,

  constraint order_payments_method_provider_rail_check
    check (
      (
        method in ('on_pickup', 'manual_transfer')
        and provider is null
        and rail is null
        and provider_payment_id = ''
        and confirmation_url = ''
      )
      or (
        method = 'online'
        and provider is not null
      )
    ),

  constraint order_payments_method_status_check
    check (
      (method = 'on_pickup' and status in ('pending', 'paid', 'cancelled', 'refunded'))
      or (method = 'manual_transfer' and status in ('awaiting_payment', 'paid', 'cancelled', 'failed', 'refunded'))
      or (method = 'online' and status in ('awaiting_payment', 'paid', 'failed', 'cancelled', 'refunded'))
    ),

  constraint order_payments_paid_settlement_check
    check (
      method <> 'on_pickup'
      or status <> 'paid'
      or settlement in ('cash', 'card_terminal')
    ),

  constraint order_payments_paid_at_check
    check (
      (status = 'paid' and paid_at is not null)
      or (status <> 'paid' and paid_at is null)
    )
);

create index if not exists order_payments_business_created_idx
  on public.order_payments (business_id, created_at desc);

create index if not exists order_payments_order_created_idx
  on public.order_payments (order_id, created_at desc);

create unique index if not exists order_payments_one_open_per_order_uidx
  on public.order_payments (order_id)
  where status in ('pending', 'awaiting_payment');

-- Старый вариант без business_id убираем, чтобы не осталось конфликтующего unique
drop index if exists public.order_payments_provider_payment_uidx;

create unique index if not exists order_payments_business_provider_payment_uidx
  on public.order_payments (business_id, provider, provider_payment_id)
  where provider is not null
    and provider_payment_id <> '';

create or replace function public.order_payments_align_with_order()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  v_business_id uuid;
  v_total integer;
begin
  select o.business_id, o.total
    into v_business_id, v_total
  from public.orders o
  where o.id = new.order_id;

  if v_business_id is null then
    raise exception 'NFCMENU: заказ для платежа не найден';
  end if;

  new.business_id := v_business_id;
  new.amount := v_total;
  return new;
end;
$$;

drop trigger if exists order_payments_align_with_order on public.order_payments;
create trigger order_payments_align_with_order
before insert on public.order_payments
for each row
execute function public.order_payments_align_with_order();

create or replace function public.order_payments_lock_identity()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if new.order_id is distinct from old.order_id
     or new.business_id is distinct from old.business_id
     or new.amount is distinct from old.amount
     or new.currency is distinct from old.currency
     or new.method is distinct from old.method
     or new.rail is distinct from old.rail
     or new.provider is distinct from old.provider then
    raise exception 'NFCMENU: поля платежа order/amount/method/rail/provider нельзя менять';
  end if;

  -- provider_payment_id: один раз '' → непусто; дальше только то же значение
  if new.provider_payment_id is distinct from old.provider_payment_id then
    if old.provider_payment_id = ''
       and new.provider_payment_id is not null
       and btrim(new.provider_payment_id) <> '' then
      null; -- разрешено первичное заполнение после ответа банка/провайдера
    else
      raise exception 'NFCMENU: provider_payment_id нельзя менять после заполнения';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists order_payments_lock_identity on public.order_payments;
create trigger order_payments_lock_identity
before update on public.order_payments
for each row
execute function public.order_payments_lock_identity();

do $$
begin
  if exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'set_updated_at'
  ) then
    drop trigger if exists order_payments_set_updated_at on public.order_payments;
    create trigger order_payments_set_updated_at
      before update on public.order_payments
      for each row
      execute function public.set_updated_at();
  end if;
end $$;

alter table public.order_payments enable row level security;

drop policy if exists "Owner reads own order payments" on public.order_payments;
create policy "Owner reads own order payments"
on public.order_payments for select
to authenticated
using (business_id = public.current_business_id());

revoke all on table public.order_payments from public, anon, authenticated;
grant select on table public.order_payments to authenticated;
grant all on table public.order_payments to service_role;

revoke all on function public.order_payments_align_with_order() from public, anon, authenticated;
revoke all on function public.order_payments_lock_identity() from public, anon, authenticated;

create or replace function public.confirm_order_payment(
  p_payment_id uuid,
  p_settlement text default null
)
returns public.order_payments
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_business_id uuid := public.current_business_id();
  v_row public.order_payments;
  v_settlement text := nullif(btrim(coalesce(p_settlement, '')), '');
  v_blocked boolean;
  v_archived boolean;
begin
  if auth.uid() is null then
    raise exception 'NFCMENU: нужна сессия владельца';
  end if;

  if v_business_id is null then
    raise exception 'NFCMENU: заведение владельца не найдено';
  end if;

  select b.is_blocked, b.is_archived
    into v_blocked, v_archived
  from public.businesses b
  where b.id = v_business_id;

  if not found then
    raise exception 'NFCMENU: заведение не найдено';
  end if;

  if coalesce(v_blocked, false) or coalesce(v_archived, false) then
    raise exception 'NFCMENU: заведение заблокировано или в архиве — подтверждение оплаты запрещено';
  end if;

  select *
    into v_row
  from public.order_payments
  where id = p_payment_id
    and business_id = v_business_id
  for update;

  if not found then
    raise exception 'NFCMENU: платёж не найден';
  end if;

  if v_row.method not in ('on_pickup', 'manual_transfer') then
    raise exception 'NFCMENU: этот платёж подтверждает только сервер';
  end if;

  if v_row.status = 'paid' then
    return v_row;
  end if;

  if v_row.method = 'on_pickup' and v_row.status <> 'pending' then
    raise exception 'NFCMENU: нельзя подтвердить оплату при получении в статусе %', v_row.status;
  end if;

  if v_row.method = 'manual_transfer' and v_row.status <> 'awaiting_payment' then
    raise exception 'NFCMENU: нельзя подтвердить перевод в статусе %', v_row.status;
  end if;

  if v_row.method = 'on_pickup' then
    if v_settlement is null or v_settlement not in ('cash', 'card_terminal') then
      raise exception 'NFCMENU: укажите settlement cash или card_terminal';
    end if;
  else
    v_settlement := null;
  end if;

  update public.order_payments
  set
    status = 'paid',
    settlement = v_settlement,
    paid_at = now(),
    failure_reason = ''
  where id = v_row.id
    and business_id = v_business_id
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.confirm_order_payment(uuid, text) from public, anon;
grant execute on function public.confirm_order_payment(uuid, text) to authenticated;

select
  '61-order-payments' as migration,
  to_regclass('public.order_payments') is not null as table_ok,
  exists (
    select 1 from pg_indexes
    where schemaname = 'public' and indexname = 'orders_id_business_id_key'
  ) as orders_composite_unique_ok,
  exists (
    select 1 from pg_constraint
    where conrelid = 'public.order_payments'::regclass
      and conname = 'order_payments_order_business_fkey'
  ) as composite_fk_ok,
  has_table_privilege('anon', 'public.order_payments', 'select') as anon_select_should_be_false,
  has_table_privilege('authenticated', 'public.order_payments', 'select') as auth_select_ok,
  has_table_privilege('authenticated', 'public.order_payments', 'update') as auth_update_should_be_false,
  has_table_privilege('authenticated', 'public.order_payments', 'insert') as auth_insert_should_be_false,
  has_table_privilege('service_role', 'public.order_payments', 'insert') as service_insert_ok,
  to_regprocedure('public.confirm_order_payment(uuid, text)') is not null as confirm_rpc_ok;

COMMIT;
