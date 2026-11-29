-- NFCMENU safe-migrations / ЭТАП Telegram B (SQL): business_bot_link_tokens
-- Одноразовые токены привязки Telegram-получателей к заведению.
-- Зависимости: businesses, business_notification_recipients (57), service_role.
-- Аддитивно: не меняет 55–57, orders, place_order, recipients DDL.
--
-- Контракт приложения (не в этой миграции):
--   raw token = base64url(24 random bytes) — ≤64 символов для t.me/Bot?start=
--   в БД только sha256(raw) hex (64 символа); plaintext никогда не хранить.
--   TTL при INSERT: expires_at = created_at + 20 minutes (ограничено CHECK).
-- Webhook / owner API на этом этапе не подключаются.

do $$
declare
  missing text[] := array[]::text[];
  col text;
  required text[] := array[
    'id', 'business_id', 'channel', 'token_hash', 'label',
    'created_by', 'expires_at', 'consumed_at', 'consumed_external_chat_id', 'created_at'
  ];
begin
  if to_regclass('public.businesses') is null then
    raise exception 'NFCMENU 58: нет public.businesses — стоп';
  end if;

  if to_regclass('public.business_notification_recipients') is null then
    raise exception
      'NFCMENU 58: нет business_notification_recipients — сначала 57-business-notification-recipients.sql';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'businesses'
      and column_name = 'id'
      and data_type = 'uuid'
  ) then
    raise exception 'NFCMENU 58: businesses.id uuid отсутствует — стоп';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'businesses'
      and column_name = 'is_blocked'
      and data_type = 'boolean'
  ) then
    raise exception 'NFCMENU 58: нет businesses.is_blocked boolean — стоп';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'businesses'
      and column_name = 'is_archived'
      and data_type = 'boolean'
  ) then
    raise exception 'NFCMENU 58: нет businesses.is_archived boolean — стоп';
  end if;

  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'NFCMENU 58: нет роли service_role — стоп';
  end if;

  if to_regclass('public.business_bot_link_tokens') is not null then
    foreach col in array required
    loop
      if not exists (
        select 1 from information_schema.columns
        where table_schema = 'public'
          and table_name = 'business_bot_link_tokens'
          and column_name = col
      ) then
        missing := missing || array[col];
      end if;
    end loop;

    if cardinality(missing) > 0 then
      raise exception
        'NFCMENU 58: business_bot_link_tokens уже есть, но несовместима (нет: %). Стоп.',
        array_to_string(missing, ', ');
    end if;

    raise notice
      'NFCMENU 58: таблица есть — create пропускаем, обновим индексы/права/функции.';
  end if;
end $$;

create table if not exists public.business_bot_link_tokens (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses (id) on delete cascade,
  channel text not null
    constraint business_bot_link_tokens_channel_check
    check (channel = 'telegram'),
  token_hash text not null
    constraint business_bot_link_tokens_token_hash_format
    check (token_hash ~ '^[0-9a-f]{64}$'),
  label text not null default ''
    constraint business_bot_link_tokens_label_length
    check (char_length(label) <= 80),
  created_by uuid not null references auth.users (id) on delete restrict,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  consumed_external_chat_id text
    constraint business_bot_link_tokens_consumed_chat_trimmed
    check (
      consumed_external_chat_id is null
      or consumed_external_chat_id = trim(consumed_external_chat_id)
    )
    constraint business_bot_link_tokens_consumed_chat_shape
    check (
      consumed_external_chat_id is null
      or (
        consumed_external_chat_id ~ '^-?[0-9]+$'
        and consumed_external_chat_id::numeric
          between -9223372036854775808::numeric
              and 9223372036854775807::numeric
      )
    ),
  created_at timestamptz not null default now(),
  constraint business_bot_link_tokens_ttl_check
    check (
      expires_at > created_at
      and expires_at <= created_at + interval '20 minutes'
    ),
  constraint business_bot_link_tokens_consumed_pair_check
    check (
      (consumed_at is null and consumed_external_chat_id is null)
      or (consumed_at is not null and consumed_external_chat_id is not null)
    )
);

comment on table public.business_bot_link_tokens is
  'NFCMENU: одноразовые Telegram link-токены. Только SHA-256 hash; plaintext запрещён. service_role only.';

comment on column public.business_bot_link_tokens.token_hash is
  'sha256(hex) от raw start-параметра (24 random bytes → base64url). Никогда не хранить raw.';

create unique index if not exists business_bot_link_tokens_token_hash_uidx
  on public.business_bot_link_tokens (token_hash);

create index if not exists business_bot_link_tokens_business_created_idx
  on public.business_bot_link_tokens (business_id, created_at desc);

create index if not exists business_bot_link_tokens_open_expires_idx
  on public.business_bot_link_tokens (expires_at)
  where consumed_at is null;

alter table public.business_bot_link_tokens enable row level security;

-- Закрыто для client roles: создание/погашение только Next.js service_role.
revoke all on table public.business_bot_link_tokens from public, anon, authenticated;
grant select, insert, update, delete on table public.business_bot_link_tokens to service_role;

-- ---------------------------------------------------------------------------
-- Атомарное погашение токена + запись получателя (одна транзакция вызова).
-- Пойманный unique на INSERT active-binding (гонка двух токенов) НЕ откатывает
-- consumed_at: подтранзакция EXCEPTION снимает только провалившийся INSERT.
-- Любая необработанная ошибка откатывает всю транзакцию вызова, включая consume.
-- Не возвращает token_hash / секреты.
-- ---------------------------------------------------------------------------
create or replace function public.consume_business_bot_link_token(
  p_token_hash text,
  p_external_chat_id text,
  p_label text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_hash text := lower(trim(coalesce(p_token_hash, '')));
  v_chat text := trim(coalesce(p_external_chat_id, ''));
  v_label text;
  v_token public.business_bot_link_tokens%rowtype;
  v_business public.businesses%rowtype;
  v_recipient public.business_notification_recipients%rowtype;
  v_recipient_id uuid;
  v_already boolean := false;
  v_now timestamptz := clock_timestamp();
  v_constraint text;
begin
  if v_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Некорректный токен';
  end if;

  if v_chat is null
     or v_chat = ''
     or v_chat !~ '^-?[0-9]+$'
     or v_chat::numeric < -9223372036854775808::numeric
     or v_chat::numeric > 9223372036854775807::numeric
  then
    raise exception 'Некорректный Telegram chat id';
  end if;

  select *
  into v_token
  from public.business_bot_link_tokens
  where token_hash = v_hash
  for update;

  if not found then
    raise exception 'Токен недействителен';
  end if;

  if v_token.channel is distinct from 'telegram' then
    raise exception 'Канал токена не поддерживается';
  end if;

  if v_token.consumed_at is not null then
    raise exception 'Токен уже использован';
  end if;

  if v_token.expires_at <= v_now then
    raise exception 'Токен истёк';
  end if;

  select *
  into v_business
  from public.businesses
  where id = v_token.business_id
  for share;

  if not found then
    raise exception 'Заведение не найдено';
  end if;

  if v_business.is_blocked or v_business.is_archived then
    raise exception 'Заведение недоступно для привязки';
  end if;

  v_label := left(
    coalesce(nullif(trim(coalesce(p_label, '')), ''), nullif(trim(v_token.label), ''), ''),
    80
  );

  -- Погашение до записи получателя. Необработанная ошибка ниже откатит и consume;
  -- пойманный unique INSERT (active_binding) consume сохранит.
  update public.business_bot_link_tokens
  set
    consumed_at = v_now,
    consumed_external_chat_id = v_chat
  where id = v_token.id
    and consumed_at is null;

  if not found then
    raise exception 'Токен уже использован';
  end if;

  select *
  into v_recipient
  from public.business_notification_recipients
  where business_id = v_token.business_id
    and channel = 'telegram'
    and external_chat_id = v_chat
    and active
  for update;

  if found then
    v_already := true;
    v_recipient_id := v_recipient.id;
    if v_label is distinct from v_recipient.label and v_label <> '' then
      update public.business_notification_recipients
      set label = v_label
      where id = v_recipient.id;
    end if;
  else
    select *
    into v_recipient
    from public.business_notification_recipients
    where business_id = v_token.business_id
      and channel = 'telegram'
      and external_chat_id = v_chat
      and not active
    order by created_at desc
    limit 1
    for update;

    if found then
      update public.business_notification_recipients
      set
        active = true,
        linked_at = v_now,
        label = case when v_label <> '' then v_label else label end
      where id = v_recipient.id;
      v_recipient_id := v_recipient.id;
    else
      begin
        insert into public.business_notification_recipients (
          business_id,
          channel,
          external_chat_id,
          label,
          active,
          linked_at
        )
        values (
          v_token.business_id,
          'telegram',
          v_chat,
          v_label,
          true,
          v_now
        )
        returning id into v_recipient_id;
      exception
        when unique_violation then
          get stacked diagnostics v_constraint = constraint_name;
          -- Только гонка по partial unique из миграции 57; иное — пробрасываем.
          if v_constraint is distinct from 'business_notification_recipients_active_binding_uidx' then
            raise;
          end if;

          select id
          into v_recipient_id
          from public.business_notification_recipients
          where business_id = v_token.business_id
            and channel = 'telegram'
            and external_chat_id = v_chat
            and active
          limit 1;

          if v_recipient_id is null then
            raise;
          end if;
          v_already := true;
      end;
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'business_id', v_token.business_id,
    'recipient_id', v_recipient_id,
    'channel', 'telegram',
    'already_linked', v_already
  );
end;
$$;

revoke all on function public.consume_business_bot_link_token(text, text, text)
  from public, anon, authenticated;
grant execute on function public.consume_business_bot_link_token(text, text, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- Cleanup: погашенные и просроченные (неиспользованные) токены.
-- ---------------------------------------------------------------------------
create or replace function public.cleanup_business_bot_link_tokens(
  p_consumed_retention_hours integer default 24,
  p_expired_retention_hours integer default 24
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_consumed_hours integer := greatest(1, least(coalesce(p_consumed_retention_hours, 24), 168));
  v_expired_hours integer := greatest(1, least(coalesce(p_expired_retention_hours, 24), 168));
  v_deleted integer := 0;
  v_n integer;
begin
  delete from public.business_bot_link_tokens
  where consumed_at is not null
    and consumed_at < clock_timestamp() - make_interval(hours => v_consumed_hours);
  get diagnostics v_n = row_count;
  v_deleted := v_deleted + coalesce(v_n, 0);

  delete from public.business_bot_link_tokens
  where consumed_at is null
    and expires_at < clock_timestamp() - make_interval(hours => v_expired_hours);
  get diagnostics v_n = row_count;
  v_deleted := v_deleted + coalesce(v_n, 0);

  return v_deleted;
end;
$$;

revoke all on function public.cleanup_business_bot_link_tokens(integer, integer)
  from public, anon, authenticated;
grant execute on function public.cleanup_business_bot_link_tokens(integer, integer)
  to service_role;

-- ПРОВЕРКА
select
  '58-business-bot-link-tokens' as migration,
  to_regclass('public.business_bot_link_tokens') is not null as table_ok,
  (
    select count(*)::integer
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'business_bot_link_tokens'
      and column_name in (
        'id', 'business_id', 'channel', 'token_hash', 'label',
        'created_by', 'expires_at', 'consumed_at', 'consumed_external_chat_id', 'created_at'
      )
  ) as required_columns_ok,
  exists (
    select 1 from pg_indexes
    where schemaname = 'public'
      and indexname = 'business_bot_link_tokens_token_hash_uidx'
  ) as token_hash_uidx_ok,
  (
    select relrowsecurity
    from pg_class
    where oid = 'public.business_bot_link_tokens'::regclass
  ) as rls_on,
  has_table_privilege('anon', 'public.business_bot_link_tokens', 'select') as anon_select_should_be_false,
  has_table_privilege('authenticated', 'public.business_bot_link_tokens', 'select') as authenticated_select_should_be_false,
  has_table_privilege('service_role', 'public.business_bot_link_tokens', 'select') as service_role_select_ok,
  has_table_privilege('service_role', 'public.business_bot_link_tokens', 'insert') as service_role_insert_ok,
  exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'consume_business_bot_link_token'
  ) as consume_rpc_ok,
  exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'cleanup_business_bot_link_tokens'
  ) as cleanup_rpc_ok,
  has_function_privilege(
    'service_role',
    'public.consume_business_bot_link_token(text, text, text)',
    'execute'
  ) as service_role_consume_ok,
  has_function_privilege(
    'authenticated',
    'public.consume_business_bot_link_token(text, text, text)',
    'execute'
  ) as authenticated_consume_should_be_false;
