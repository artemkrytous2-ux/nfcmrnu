-- NFCMENU safe-migrations / service_role SELECT for guest orders API
-- Аддитивно. Только GRANT SELECT. Не трогает RLS, политики, функции, revoke.
-- Зависимости: public.businesses, public.orders, public.order_items,
--              public.guest_order_requests (миграция 55), роль service_role.
--
-- Чинит Production 503 «Не удалось проверить заведение»:
-- PostgREST 403 / Postgres 42501 permission denied for table businesses
-- при чтении через SUPABASE_SERVICE_ROLE_KEY.

do $$
begin
  if to_regclass('public.businesses') is null then
    raise exception 'NFCMENU 56: нет public.businesses — стоп';
  end if;

  if to_regclass('public.orders') is null then
    raise exception 'NFCMENU 56: нет public.orders — стоп';
  end if;

  if to_regclass('public.order_items') is null then
    raise exception 'NFCMENU 56: нет public.order_items — стоп';
  end if;

  if to_regclass('public.guest_order_requests') is null then
    raise exception 'NFCMENU 56: нет public.guest_order_requests — сначала 55-guest-order-idempotency.sql';
  end if;

  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'NFCMENU 56: нет роли service_role — стоп';
  end if;
end $$;

grant select on table public.businesses to service_role;
grant select on table public.orders to service_role;
grant select on table public.order_items to service_role;
grant select on table public.guest_order_requests to service_role;

-- ПРОВЕРКА: has_table_privilege после GRANT
select
  has_table_privilege('service_role', 'public.businesses', 'select') as businesses_select_ok,
  has_table_privilege('service_role', 'public.orders', 'select') as orders_select_ok,
  has_table_privilege('service_role', 'public.order_items', 'select') as order_items_select_ok,
  has_table_privilege('service_role', 'public.guest_order_requests', 'select') as guest_order_requests_select_ok;
