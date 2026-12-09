-- NFCMENU safe-migrations / 75: cashier_accounts + cashier_invites (Auth «КАССА»)
-- Аддитивно. Не применять на Production без согласования.
-- Зависит от: public.businesses (owner_id, is_blocked, is_archived), auth.users, service_role.
-- НЕ связан с Telegram recipients / bot link tokens (69) — отдельные сущности.
-- НЕ создаёт и НЕ меняет orders / order_items: КАССА — параллельный канал к тем же заказам.
--
-- Контракт приложения (Next, не в этой миграции):
--   raw invite = base64url(24 random bytes); в БД только sha256(raw) hex.
--   TTL: expires_at ≤ created_at + 48 hours.
--   Auth: синтетический email + app_metadata.nfcmenu_role = 'cashier'.
--   Активация: createUser → consume_cashier_invite; при сбое consume — deleteUser.
--   business_id / роль с клиента НЕ доверять; только assert_active_cashier_account().
--   Будущие API кассы: фильтр заказов по business_id из assert; статусы — общие.

do $$
declare
  missing text[] := array[]::text[];
  col text;
  accounts_required text[] := array[
    'id', 'business_id', 'auth_user_id', 'login', 'display_name',
    'active', 'created_at', 'disabled_at'
  ];
  invites_required text[] := array[
    'id', 'business_id', 'token_hash', 'login', 'display_name',
    'created_by', 'expires_at', 'consumed_at', 'consumed_cashier_id', 'created_at'
  ];
begin
  if to_regclass('public.businesses') is null then
    raise exception 'NFCMENU 75: нет public.businesses — стоп';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'businesses'
      and column_name = 'owner_id'
      and data_type = 'uuid'
  ) then
    raise exception 'NFCMENU 75: businesses.owner_id uuid отсутствует — стоп';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'businesses'
      and column_name = 'is_blocked'
      and data_type = 'boolean'
  ) then
    raise exception 'NFCMENU 75: нет businesses.is_blocked boolean — стоп';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'businesses'
      and column_name = 'is_archived'
      and data_type = 'boolean'
  ) then
    raise exception 'NFCMENU 75: нет businesses.is_archived boolean — стоп';
  end if;

  if to_regnamespace('auth') is null or to_regclass('auth.users') is null then
    raise exception 'NFCMENU 75: нет auth.users — стоп';
  end if;

  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'NFCMENU 75: нет роли service_role — стоп';
  end if;

  if to_regclass('public.cashier_accounts') is not null then
    foreach col in array accounts_required
    loop
      if not exists (
        select 1 from information_schema.columns
        where table_schema = 'public'
          and table_name = 'cashier_accounts'
          and column_name = col
      ) then
        missing := missing || array[('cashier_accounts.' || col)];
      end if;
    end loop;
  end if;

  if to_regclass('public.cashier_invites') is not null then
    foreach col in array invites_required
    loop
      if not exists (
        select 1 from information_schema.columns
        where table_schema = 'public'
          and table_name = 'cashier_invites'
          and column_name = col
      ) then
        missing := missing || array[('cashier_invites.' || col)];
      end if;
    end loop;
  end if;

  if cardinality(missing) > 0 then
    raise exception
      'NFCMENU 75: таблицы уже есть, но несовместимы (нет: %). Стоп.',
      array_to_string(missing, ', ');
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1) cashier_accounts
-- ---------------------------------------------------------------------------
create table if not exists public.cashier_accounts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  auth_user_id uuid not null references auth.users (id) on delete restrict,
  login text not null
    constraint cashier_accounts_login_normalized
      check (login = lower(login) and login = trim(login))
    constraint cashier_accounts_login_format
      check (login ~ '^[a-z0-9._-]{3,64}$'),
  display_name text not null default ''
    constraint cashier_accounts_display_name_length
      check (char_length(display_name) <= 80),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  disabled_at timestamptz,
  constraint cashier_accounts_active_disabled_pair check (
    (active = true and disabled_at is null)
    or (active = false and disabled_at is not null)
  )
);

comment on table public.cashier_accounts is
  'NFCMENU 75: Auth-кассиры приложения КАССА. Не связано с Telegram recipients.';

comment on column public.cashier_accounts.login is
  'Нормализованный login (lower/trim); уникален внутри business_id.';

comment on column public.cashier_accounts.auth_user_id is
  'Supabase Auth user; app_metadata.nfcmenu_role должен быть cashier (проверяет consume).';

-- Один Auth-user = один кассир (одно заведение).
create unique index if not exists cashier_accounts_auth_user_id_uidx
  on public.cashier_accounts (auth_user_id);

-- Login уникален внутри заведения.
create unique index if not exists cashier_accounts_business_login_uidx
  on public.cashier_accounts (business_id, login);

create index if not exists cashier_accounts_business_active_idx
  on public.cashier_accounts (business_id)
  where active;

-- Владелец не может быть кассиром своего (и любого) заведения как Auth-cashier.
create or replace function public.cashier_accounts_reject_owner_auth_user()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if exists (
    select 1
    from public.businesses b
    where b.owner_id = new.auth_user_id
  ) then
    raise exception 'NFCMENU 75: владелец заведения не может быть Auth-кассиром';
  end if;
  return new;
end;
$$;

drop trigger if exists cashier_accounts_reject_owner_auth_user_trg
  on public.cashier_accounts;
create trigger cashier_accounts_reject_owner_auth_user_trg
  before insert or update of auth_user_id
  on public.cashier_accounts
  for each row
  execute function public.cashier_accounts_reject_owner_auth_user();

-- Кассир (и клиентский UPDATE) не может менять привязку / login.
create or replace function public.cashier_accounts_protect_immutable_columns()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if new.business_id is distinct from old.business_id then
    raise exception 'NFCMENU 75: business_id кассира неизменяем';
  end if;
  if new.auth_user_id is distinct from old.auth_user_id then
    raise exception 'NFCMENU 75: auth_user_id кассира неизменяем';
  end if;
  if new.login is distinct from old.login then
    raise exception 'NFCMENU 75: login кассира неизменяем';
  end if;
  return new;
end;
$$;

drop trigger if exists cashier_accounts_protect_immutable_columns_trg
  on public.cashier_accounts;
create trigger cashier_accounts_protect_immutable_columns_trg
  before update
  on public.cashier_accounts
  for each row
  execute function public.cashier_accounts_protect_immutable_columns();

alter table public.cashier_accounts enable row level security;

revoke all on table public.cashier_accounts from public, anon, authenticated;
grant select on table public.cashier_accounts to authenticated;
grant select, insert, update, delete on table public.cashier_accounts to service_role;

drop policy if exists "Owner reads own cashier accounts" on public.cashier_accounts;
create policy "Owner reads own cashier accounts"
  on public.cashier_accounts
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.businesses b
      where b.id = cashier_accounts.business_id
        and b.owner_id = (select auth.uid())
    )
  );

drop policy if exists "Cashier reads own cashier account" on public.cashier_accounts;
create policy "Cashier reads own cashier account"
  on public.cashier_accounts
  for select
  to authenticated
  using (auth_user_id = (select auth.uid()));

-- Нет policy INSERT/UPDATE/DELETE для authenticated → мутации только SECURITY DEFINER / service_role.

-- ---------------------------------------------------------------------------
-- 2) cashier_invites
-- ---------------------------------------------------------------------------
create table if not exists public.cashier_invites (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  token_hash text not null
    constraint cashier_invites_token_hash_format
      check (token_hash ~ '^[0-9a-f]{64}$'),
  login text not null
    constraint cashier_invites_login_normalized
      check (login = lower(login) and login = trim(login))
    constraint cashier_invites_login_format
      check (login ~ '^[a-z0-9._-]{3,64}$'),
  display_name text not null default ''
    constraint cashier_invites_display_name_length
      check (char_length(display_name) <= 80),
  created_by uuid not null references auth.users (id) on delete restrict,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  consumed_cashier_id uuid references public.cashier_accounts (id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint cashier_invites_ttl_check
    check (
      expires_at > created_at
      and expires_at <= created_at + interval '48 hours'
    ),
  constraint cashier_invites_consumed_pair_check
    check (
      (consumed_at is null and consumed_cashier_id is null)
      or (consumed_at is not null and consumed_cashier_id is not null)
    )
);

comment on table public.cashier_invites is
  'NFCMENU 75: одноразовые приглашения Auth-кассиров. Только SHA-256 hash; raw запрещён.';

comment on column public.cashier_invites.token_hash is
  'sha256(hex) от raw invite (24 random bytes → base64url). Никогда не хранить raw.';

create unique index if not exists cashier_invites_token_hash_uidx
  on public.cashier_invites (token_hash);

-- Одно открытое приглашение на login в рамках заведения (в т.ч. просроченное неconsumed).
create unique index if not exists cashier_invites_business_login_open_uidx
  on public.cashier_invites (business_id, login)
  where consumed_at is null;

create index if not exists cashier_invites_business_created_idx
  on public.cashier_invites (business_id, created_at desc);

create index if not exists cashier_invites_open_expires_idx
  on public.cashier_invites (expires_at)
  where consumed_at is null;

alter table public.cashier_invites enable row level security;

-- Как Telegram link tokens: клиентам закрыто; INSERT/consume через service_role / RPC.
revoke all on table public.cashier_invites from public, anon, authenticated;
grant select, insert, update, delete on table public.cashier_invites to service_role;

-- Owner может видеть приглашения своего заведения (без raw token — его и нет в БД).
grant select on table public.cashier_invites to authenticated;

drop policy if exists "Owner reads own cashier invites" on public.cashier_invites;
create policy "Owner reads own cashier invites"
  on public.cashier_invites
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.businesses b
      where b.id = cashier_invites.business_id
        and b.owner_id = (select auth.uid())
    )
  );

-- ---------------------------------------------------------------------------
-- 3) RPC: assert_active_cashier_account
-- ---------------------------------------------------------------------------
create or replace function public.assert_active_cashier_account()
returns table (
  cashier_id uuid,
  business_id uuid,
  login text,
  display_name text
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_uid uuid := auth.uid();
  v_role text;
  v_cashier public.cashier_accounts%rowtype;
  v_blocked boolean;
  v_archived boolean;
begin
  if v_uid is null then
    raise exception 'NFCMENU 75: требуется аутентификация кассира';
  end if;

  select coalesce(u.raw_app_meta_data->>'nfcmenu_role', '')
    into v_role
  from auth.users u
  where u.id = v_uid;

  if not found then
    raise exception 'NFCMENU 75: пользователь Auth не найден';
  end if;

  if v_role is distinct from 'cashier' then
    raise exception 'NFCMENU 75: роль кассира не подтверждена';
  end if;

  select *
    into v_cashier
  from public.cashier_accounts c
  where c.auth_user_id = v_uid
  for share;

  if not found then
    raise exception 'NFCMENU 75: аккаунт кассира не найден';
  end if;

  if not v_cashier.active then
    raise exception 'NFCMENU 75: аккаунт кассира отключён';
  end if;

  select b.is_blocked, b.is_archived
    into v_blocked, v_archived
  from public.businesses b
  where b.id = v_cashier.business_id;

  if not found then
    raise exception 'NFCMENU 75: заведение не найдено';
  end if;

  if coalesce(v_blocked, false) or coalesce(v_archived, false) then
    raise exception 'NFCMENU 75: заведение заблокировано или в архиве';
  end if;

  cashier_id := v_cashier.id;
  business_id := v_cashier.business_id;
  login := v_cashier.login;
  display_name := v_cashier.display_name;
  return next;
end;
$$;

comment on function public.assert_active_cashier_account() is
  'NFCMENU 75: auth.uid() → активный cashier_accounts + доступное заведение. Вызывать на каждом запросе кассы.';

revoke all on function public.assert_active_cashier_account()
  from public, anon;
grant execute on function public.assert_active_cashier_account()
  to authenticated;
-- service_role: auth.uid() обычно NULL — не выдаём; сервер ходит с JWT кассира.

-- ---------------------------------------------------------------------------
-- 4) RPC: get_my_cashier_context
-- ---------------------------------------------------------------------------
create or replace function public.get_my_cashier_context()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_row record;
begin
  select *
    into v_row
  from public.assert_active_cashier_account();

  return jsonb_build_object(
    'ok', true,
    'cashier_id', v_row.cashier_id,
    'business_id', v_row.business_id,
    'login', v_row.login,
    'display_name', v_row.display_name
  );
end;
$$;

comment on function public.get_my_cashier_context() is
  'NFCMENU 75: JSON-контекст кассы для gate (без заказов/PII).';

revoke all on function public.get_my_cashier_context()
  from public, anon;
grant execute on function public.get_my_cashier_context()
  to authenticated;

-- ---------------------------------------------------------------------------
-- 5) RPC: consume_cashier_invite
-- Атомарно: FOR UPDATE invite → INSERT cashier_accounts → mark consumed.
-- Идемпотентность: повтор с тем же auth_user_id после успеха → ok.
-- Гонка: второй concurrent UPDATE consumed_at IS NULL → «уже использован».
-- Auth user должен уже существовать (createUser до вызова); роль cashier в app_metadata.
-- ---------------------------------------------------------------------------
create or replace function public.consume_cashier_invite(
  p_token_hash text,
  p_auth_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_hash text := lower(trim(coalesce(p_token_hash, '')));
  v_now timestamptz := clock_timestamp();
  v_invite public.cashier_invites%rowtype;
  v_business public.businesses%rowtype;
  v_role text;
  v_cashier_id uuid;
  v_existing public.cashier_accounts%rowtype;
  v_already boolean := false;
begin
  if v_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'NFCMENU 75: некорректный токен приглашения';
  end if;

  if p_auth_user_id is null then
    raise exception 'NFCMENU 75: не указан Auth-пользователь';
  end if;

  select coalesce(u.raw_app_meta_data->>'nfcmenu_role', '')
    into v_role
  from auth.users u
  where u.id = p_auth_user_id;

  if not found then
    raise exception 'NFCMENU 75: Auth-пользователь не найден';
  end if;

  if v_role is distinct from 'cashier' then
    raise exception 'NFCMENU 75: у Auth-пользователя должна быть роль cashier';
  end if;

  if exists (
    select 1 from public.businesses b where b.owner_id = p_auth_user_id
  ) then
    raise exception 'NFCMENU 75: владелец заведения не может активировать приглашение кассира';
  end if;

  select *
    into v_invite
  from public.cashier_invites
  where token_hash = v_hash
  for update;

  if not found then
    raise exception 'NFCMENU 75: приглашение недействительно';
  end if;

  -- Идемпотентный повтор после успешного consume (сеть оборвалась на ответе).
  if v_invite.consumed_at is not null then
    select *
      into v_existing
    from public.cashier_accounts
    where id = v_invite.consumed_cashier_id;

    if found and v_existing.auth_user_id = p_auth_user_id then
      return jsonb_build_object(
        'ok', true,
        'cashier_id', v_existing.id,
        'business_id', v_existing.business_id,
        'login', v_existing.login,
        'already_activated', true
      );
    end if;

    raise exception 'NFCMENU 75: приглашение уже использовано';
  end if;

  if v_invite.expires_at <= v_now then
    raise exception 'NFCMENU 75: приглашение истекло';
  end if;

  select *
    into v_business
  from public.businesses
  where id = v_invite.business_id
  for share;

  if not found then
    raise exception 'NFCMENU 75: заведение не найдено';
  end if;

  if v_business.is_blocked or v_business.is_archived then
    raise exception 'NFCMENU 75: заведение недоступно для активации';
  end if;

  -- Уже есть кассир с этим Auth user (другой invite / повтор createUser).
  select *
    into v_existing
  from public.cashier_accounts
  where auth_user_id = p_auth_user_id
  for share;

  if found then
    if v_existing.business_id = v_invite.business_id
       and v_existing.login = v_invite.login then
      -- Связать «осиротевший» успех: аккаунт есть, invite ещё open (частичный сбой наоборот редок).
      update public.cashier_invites
      set
        consumed_at = v_now,
        consumed_cashier_id = v_existing.id
      where id = v_invite.id
        and consumed_at is null;

      if not found then
        raise exception 'NFCMENU 75: приглашение уже использовано';
      end if;

      return jsonb_build_object(
        'ok', true,
        'cashier_id', v_existing.id,
        'business_id', v_existing.business_id,
        'login', v_existing.login,
        'already_activated', true
      );
    end if;

    raise exception 'NFCMENU 75: Auth-пользователь уже привязан к другому кассиру';
  end if;

  -- Login уже занят в заведении (повторное приглашение после активации).
  if exists (
    select 1
    from public.cashier_accounts c
    where c.business_id = v_invite.business_id
      and c.login = v_invite.login
  ) then
    raise exception 'NFCMENU 75: login кассира уже занят в этом заведении';
  end if;

  insert into public.cashier_accounts (
    business_id,
    auth_user_id,
    login,
    display_name,
    active,
    disabled_at
  )
  values (
    v_invite.business_id,
    p_auth_user_id,
    v_invite.login,
    v_invite.display_name,
    true,
    null
  )
  returning id into v_cashier_id;

  update public.cashier_invites
  set
    consumed_at = v_now,
    consumed_cashier_id = v_cashier_id
  where id = v_invite.id
    and consumed_at is null;

  if not found then
    -- Гонка: другой воркер успел раньше. Откат всей транзакции (включая INSERT).
    raise exception 'NFCMENU 75: приглашение уже использовано';
  end if;

  return jsonb_build_object(
    'ok', true,
    'cashier_id', v_cashier_id,
    'business_id', v_invite.business_id,
    'login', v_invite.login,
    'already_activated', v_already
  );
end;
$$;

comment on function public.consume_cashier_invite(text, uuid) is
  'NFCMENU 75: one-shot consume invite + create cashier_accounts. service_role only. Идемпотентно для того же auth_user_id.';

revoke all on function public.consume_cashier_invite(text, uuid)
  from public, anon, authenticated;
grant execute on function public.consume_cashier_invite(text, uuid)
  to service_role;

-- ---------------------------------------------------------------------------
-- 6) RPC: owner_disable_cashier / owner_enable_cashier
-- ---------------------------------------------------------------------------
create or replace function public.owner_disable_cashier(p_cashier_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_uid uuid := auth.uid();
  v_cashier public.cashier_accounts%rowtype;
  v_now timestamptz := clock_timestamp();
begin
  if v_uid is null then
    raise exception 'NFCMENU 75: требуется аутентификация владельца';
  end if;

  if p_cashier_id is null then
    raise exception 'NFCMENU 75: не указан кассир';
  end if;

  select c.*
    into v_cashier
  from public.cashier_accounts c
  join public.businesses b on b.id = c.business_id
  where c.id = p_cashier_id
    and b.owner_id = v_uid
  for update of c;

  if not found then
    raise exception 'NFCMENU 75: кассир не найден или нет прав';
  end if;

  if not v_cashier.active then
    return jsonb_build_object(
      'ok', true,
      'cashier_id', v_cashier.id,
      'active', false,
      'already', true
    );
  end if;

  update public.cashier_accounts
  set
    active = false,
    disabled_at = v_now
  where id = v_cashier.id;

  return jsonb_build_object(
    'ok', true,
    'cashier_id', v_cashier.id,
    'active', false,
    'disabled_at', v_now,
    'already', false
  );
end;
$$;

comment on function public.owner_disable_cashier(uuid) is
  'NFCMENU 75: владелец отключает кассира своего заведения (active=false). Сессии Auth отзывает приложение.';

revoke all on function public.owner_disable_cashier(uuid)
  from public, anon;
grant execute on function public.owner_disable_cashier(uuid)
  to authenticated;

create or replace function public.owner_enable_cashier(p_cashier_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_uid uuid := auth.uid();
  v_cashier public.cashier_accounts%rowtype;
begin
  if v_uid is null then
    raise exception 'NFCMENU 75: требуется аутентификация владельца';
  end if;

  if p_cashier_id is null then
    raise exception 'NFCMENU 75: не указан кассир';
  end if;

  select c.*
    into v_cashier
  from public.cashier_accounts c
  join public.businesses b on b.id = c.business_id
  where c.id = p_cashier_id
    and b.owner_id = v_uid
  for update of c;

  if not found then
    raise exception 'NFCMENU 75: кассир не найден или нет прав';
  end if;

  if v_cashier.active then
    return jsonb_build_object(
      'ok', true,
      'cashier_id', v_cashier.id,
      'active', true,
      'already', true
    );
  end if;

  -- Восстанавливаем ту же учётную запись (тот же auth_user_id / login), без дубликата.
  update public.cashier_accounts
  set
    active = true,
    disabled_at = null
  where id = v_cashier.id;

  return jsonb_build_object(
    'ok', true,
    'cashier_id', v_cashier.id,
    'active', true,
    'already', false
  );
end;
$$;

comment on function public.owner_enable_cashier(uuid) is
  'NFCMENU 75: повторное включение существующего кассира (без нового Auth-пользователя).';

revoke all on function public.owner_enable_cashier(uuid)
  from public, anon;
grant execute on function public.owner_enable_cashier(uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- ПРОВЕРКА
-- ---------------------------------------------------------------------------
select
  '75-cashier-accounts-and-invites' as migration,
  to_regclass('public.cashier_accounts') is not null as cashier_accounts_ok,
  to_regclass('public.cashier_invites') is not null as cashier_invites_ok,
  (
    select relrowsecurity
    from pg_class
    where oid = 'public.cashier_accounts'::regclass
  ) as accounts_rls_on,
  (
    select relrowsecurity
    from pg_class
    where oid = 'public.cashier_invites'::regclass
  ) as invites_rls_on,
  has_table_privilege('anon', 'public.cashier_accounts', 'select') as anon_accounts_select_should_be_false,
  has_table_privilege('anon', 'public.cashier_invites', 'select') as anon_invites_select_should_be_false,
  has_table_privilege('authenticated', 'public.cashier_accounts', 'insert')
    as authenticated_accounts_insert_should_be_false,
  has_table_privilege('authenticated', 'public.cashier_invites', 'insert')
    as authenticated_invites_insert_should_be_false,
  to_regprocedure('public.assert_active_cashier_account()') is not null as assert_ok,
  to_regprocedure('public.get_my_cashier_context()') is not null as context_ok,
  to_regprocedure('public.consume_cashier_invite(text,uuid)') is not null as consume_ok,
  to_regprocedure('public.owner_disable_cashier(uuid)') is not null as disable_ok,
  to_regprocedure('public.owner_enable_cashier(uuid)') is not null as enable_ok,
  has_function_privilege(
    'authenticated',
    'public.assert_active_cashier_account()',
    'execute'
  ) as authenticated_assert_ok,
  has_function_privilege(
    'service_role',
    'public.consume_cashier_invite(text,uuid)',
    'execute'
  ) as service_consume_ok,
  has_function_privilege(
    'authenticated',
    'public.consume_cashier_invite(text,uuid)',
    'execute'
  ) as authenticated_consume_should_be_false;
