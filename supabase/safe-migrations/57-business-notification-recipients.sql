-- NFCMENU safe-migrations / ЭТАП Telegram A: business_notification_recipients
-- Получатели уведомлений заведения (Telegram сейчас; канал max зарезервирован).
-- Зависимости: public.businesses, public.current_business_id(), роль service_role.
-- Аддитивно: не трогает businesses / orders / place_order / guest_order_*.
-- Не хранит bot token и секреты Telegram.
-- Не создаёт link_tokens и outbox (этапы B/D).

do $$
declare
  missing text[] := array[]::text[];
  col text;
  required text[] := array[
    'id', 'business_id', 'channel', 'external_chat_id',
    'label', 'active', 'linked_at', 'created_at'
  ];
begin
  if to_regclass('public.businesses') is null then
    raise exception 'NFCMENU 57: нет public.businesses — стоп';
  end if;

  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'businesses'
      and column_name = 'owner_id'
      and data_type = 'uuid'
  ) then
    raise exception 'NFCMENU 57: businesses.owner_id uuid отсутствует — стоп';
  end if;

  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'businesses'
      and column_name = 'id'
      and data_type = 'uuid'
  ) then
    raise exception 'NFCMENU 57: businesses.id uuid отсутствует — стоп';
  end if;

  if not exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'current_business_id'
  ) then
    raise exception 'NFCMENU 57: нет current_business_id() — стоп';
  end if;

  if not exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'is_superadmin'
  ) then
    raise exception 'NFCMENU 57: нет is_superadmin() — стоп (нужен для restrictive RLS)';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'businesses'
      and column_name = 'is_blocked'
      and data_type = 'boolean'
  ) then
    raise exception 'NFCMENU 57: нет businesses.is_blocked boolean — стоп';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'businesses'
      and column_name = 'is_archived'
      and data_type = 'boolean'
  ) then
    raise exception 'NFCMENU 57: нет businesses.is_archived boolean — сначала 25-add-is-archived.sql';
  end if;

  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'NFCMENU 57: нет роли service_role — стоп';
  end if;

  if to_regclass('public.business_notification_recipients') is not null then
    foreach col in array required
    loop
      if not exists (
        select 1 from information_schema.columns
        where table_schema = 'public'
          and table_name = 'business_notification_recipients'
          and column_name = col
      ) then
        missing := missing || array[col];
      end if;
    end loop;

    if cardinality(missing) > 0 then
      raise exception
        'NFCMENU 57: business_notification_recipients уже есть, но несовместима (нет: %). Стоп.',
        array_to_string(missing, ', ');
    end if;

    raise notice
      'NFCMENU 57: таблица есть — create пропускаем, обновим индексы/права/политики по имени.';
  end if;
end $$;

-- external_chat_id: text, не bigint.
-- Telegram chat_id — signed int64 (в т.ч. отрицательные id групп/каналов).
-- text сохраняет полное значение через PostgREST/JS без потери precision (>2^53-1).
create table if not exists public.business_notification_recipients (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  channel text not null
    constraint business_notification_recipients_channel_check
    check (channel in ('telegram', 'max')),
  external_chat_id text not null
    constraint business_notification_recipients_external_chat_id_length
    check (char_length(external_chat_id) between 1 and 64)
    constraint business_notification_recipients_external_chat_id_trimmed
    check (external_chat_id = trim(external_chat_id)),
  label text not null default ''
    constraint business_notification_recipients_label_length
    check (char_length(label) <= 80),
  active boolean not null default true,
  linked_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

-- Shape-CHECK отдельно: идемпотентный upgrade (в т.ч. с черновика 57) + единый источник правды.
-- telegram: TEXT, но значение ∈ signed int64 (через numeric, без потери precision в хранении).
alter table public.business_notification_recipients
  drop constraint if exists business_notification_recipients_external_chat_id_shape;

alter table public.business_notification_recipients
  add constraint business_notification_recipients_external_chat_id_shape
  check (
    (
      channel = 'telegram'
      and external_chat_id ~ '^-?[0-9]+$'
      and external_chat_id::numeric
        between -9223372036854775808::numeric
            and 9223372036854775807::numeric
    )
    or (
      channel = 'max'
      and external_chat_id ~ '^[A-Za-z0-9_.:\-]{1,64}$'
    )
  );

comment on table public.business_notification_recipients is
  'NFCMENU: получатели push-уведомлений заведения (Telegram/MAX). Без bot token.';

comment on column public.business_notification_recipients.external_chat_id is
  'Внешний id чата/пользователя. Для telegram — TEXT с десятичной записью signed int64.';

-- Активная привязка: один внешний аккаунт на (заведение, канал) не дублируется.
create unique index if not exists business_notification_recipients_active_binding_uidx
  on public.business_notification_recipients (business_id, channel, external_chat_id)
  where active;

-- Поиск активных получателей при рассылке заказа.
create index if not exists business_notification_recipients_business_active_idx
  on public.business_notification_recipients (business_id)
  where active;

create index if not exists business_notification_recipients_business_channel_active_idx
  on public.business_notification_recipients (business_id, channel)
  where active;

alter table public.business_notification_recipients enable row level security;

-- anon: закрыто. public: закрыто. authenticated: только через RLS владельца.
revoke all on table public.business_notification_recipients from public, anon;
grant select, insert, update, delete on table public.business_notification_recipients to authenticated;

-- Серверная отправка уведомлений (Next.js service_role): чтение активных + управление привязкой с сервера.
grant select, insert, update, delete on table public.business_notification_recipients to service_role;

drop policy if exists "Owner reads own notification recipients" on public.business_notification_recipients;
create policy "Owner reads own notification recipients"
on public.business_notification_recipients for select
to authenticated
using (business_id = public.current_business_id());

drop policy if exists "Owner inserts own notification recipients" on public.business_notification_recipients;
create policy "Owner inserts own notification recipients"
on public.business_notification_recipients for insert
to authenticated
with check (business_id = public.current_business_id());

drop policy if exists "Owner updates own notification recipients" on public.business_notification_recipients;
create policy "Owner updates own notification recipients"
on public.business_notification_recipients for update
to authenticated
using (business_id = public.current_business_id())
with check (business_id = public.current_business_id());

drop policy if exists "Owner deletes own notification recipients" on public.business_notification_recipients;
create policy "Owner deletes own notification recipients"
on public.business_notification_recipients for delete
to authenticated
using (business_id = public.current_business_id());

-- Superadmin: полный доступ (паттерн 30-portfolio). Без этих permissive-политик
-- ветка is_superadmin() в restrictive не даёт реального доступа.
drop policy if exists "Superadmin reads notification recipients" on public.business_notification_recipients;
create policy "Superadmin reads notification recipients"
on public.business_notification_recipients for select
to authenticated
using (public.is_superadmin());

drop policy if exists "Superadmin inserts notification recipients" on public.business_notification_recipients;
create policy "Superadmin inserts notification recipients"
on public.business_notification_recipients for insert
to authenticated
with check (public.is_superadmin());

drop policy if exists "Superadmin updates notification recipients" on public.business_notification_recipients;
create policy "Superadmin updates notification recipients"
on public.business_notification_recipients for update
to authenticated
using (public.is_superadmin())
with check (public.is_superadmin());

drop policy if exists "Superadmin deletes notification recipients" on public.business_notification_recipients;
create policy "Superadmin deletes notification recipients"
on public.business_notification_recipients for delete
to authenticated
using (public.is_superadmin());

-- Restrictive: заблокированные / архивные владельцы не управляют получателями (паттерн 30-portfolio).
-- SELECT владельца не режем. service_role обходит RLS.
-- is_superadmin() в restrictive пропускает суперадмина при INSERT/UPDATE/DELETE.
drop policy if exists "Blocked owner cannot insert notification recipients" on public.business_notification_recipients;
create policy "Blocked owner cannot insert notification recipients"
on public.business_notification_recipients as restrictive
for insert
to authenticated
with check (
  public.is_superadmin()
  or exists (
    select 1
    from public.businesses as venue
    where venue.id = business_id
      and venue.owner_id = auth.uid()
      and not venue.is_blocked
      and not venue.is_archived
  )
);

drop policy if exists "Blocked owner cannot update notification recipients" on public.business_notification_recipients;
create policy "Blocked owner cannot update notification recipients"
on public.business_notification_recipients as restrictive
for update
to authenticated
using (
  public.is_superadmin()
  or exists (
    select 1
    from public.businesses as venue
    where venue.id = business_id
      and venue.owner_id = auth.uid()
      and not venue.is_blocked
      and not venue.is_archived
  )
)
with check (
  public.is_superadmin()
  or exists (
    select 1
    from public.businesses as venue
    where venue.id = business_id
      and venue.owner_id = auth.uid()
      and not venue.is_blocked
      and not venue.is_archived
  )
);

drop policy if exists "Blocked owner cannot delete notification recipients" on public.business_notification_recipients;
create policy "Blocked owner cannot delete notification recipients"
on public.business_notification_recipients as restrictive
for delete
to authenticated
using (
  public.is_superadmin()
  or exists (
    select 1
    from public.businesses as venue
    where venue.id = business_id
      and venue.owner_id = auth.uid()
      and not venue.is_blocked
      and not venue.is_archived
  )
);

-- ПРОВЕРКА
select
  '57-business-notification-recipients' as migration,
  to_regclass('public.business_notification_recipients') is not null as table_ok,
  (
    select count(*)::integer
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'business_notification_recipients'
      and column_name in (
        'id', 'business_id', 'channel', 'external_chat_id',
        'label', 'active', 'linked_at', 'created_at'
      )
  ) as required_columns_ok,
  (
    select c.data_type
    from information_schema.columns c
    where c.table_schema = 'public'
      and c.table_name = 'business_notification_recipients'
      and c.column_name = 'external_chat_id'
  ) as external_chat_id_type,
  (
    select pg_get_constraintdef(c.oid)
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = 'business_notification_recipients'
      and c.conname = 'business_notification_recipients_external_chat_id_shape'
  ) as telegram_int64_check_def,
  (
    select count(*)::integer
    from pg_policies
    where schemaname = 'public'
      and tablename = 'business_notification_recipients'
  ) as policy_count,
  (
    select count(*)::integer
    from pg_policies
    where schemaname = 'public'
      and tablename = 'business_notification_recipients'
      and permissive = 'RESTRICTIVE'
  ) as restrictive_policy_count,
  has_table_privilege('anon', 'public.business_notification_recipients', 'select') as anon_select_should_be_false,
  has_table_privilege('authenticated', 'public.business_notification_recipients', 'select') as authenticated_select_ok,
  has_table_privilege('service_role', 'public.business_notification_recipients', 'select') as service_role_select_ok,
  has_table_privilege('service_role', 'public.business_notification_recipients', 'insert') as service_role_insert_ok,
  exists (
    select 1 from pg_indexes
    where schemaname = 'public'
      and indexname = 'business_notification_recipients_active_binding_uidx'
  ) as active_binding_uidx_ok,
  exists (
    select 1 from pg_indexes
    where schemaname = 'public'
      and indexname = 'business_notification_recipients_business_channel_active_idx'
  ) as channel_active_idx_ok;
