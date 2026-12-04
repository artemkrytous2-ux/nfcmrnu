-- NFCMENU safe-migrations / 69: Telegram cashier invites + recipient roles
-- Аддитивно. Не применять на Production без согласования.
-- Зависит от: 57 recipients, 58 link tokens, 68 one-chat-one-business (рекомендуется).
-- Не ломает: outbox, enqueue, kick/cron, owner self-link.

do $$
begin
  if to_regclass('public.business_notification_recipients') is null then
    raise exception 'NFCMENU 69: нет business_notification_recipients — сначала 57';
  end if;
  if to_regclass('public.business_bot_link_tokens') is null then
    raise exception 'NFCMENU 69: нет business_bot_link_tokens — сначала 58';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1) Columns: token purpose + recipient role
-- ---------------------------------------------------------------------------
alter table public.business_bot_link_tokens
  add column if not exists link_kind text;

update public.business_bot_link_tokens
set link_kind = 'owner'
where link_kind is null;

alter table public.business_bot_link_tokens
  alter column link_kind set default 'owner';

alter table public.business_bot_link_tokens
  alter column link_kind set not null;

alter table public.business_bot_link_tokens
  drop constraint if exists business_bot_link_tokens_link_kind_check;

alter table public.business_bot_link_tokens
  add constraint business_bot_link_tokens_link_kind_check
  check (link_kind in ('owner', 'cashier'));

comment on column public.business_bot_link_tokens.link_kind is
  'NFCMENU 69: owner = личная привязка владельца; cashier = приглашение кассира.';

alter table public.business_notification_recipients
  add column if not exists recipient_role text;

update public.business_notification_recipients
set recipient_role = 'owner'
where recipient_role is null;

alter table public.business_notification_recipients
  alter column recipient_role set default 'owner';

alter table public.business_notification_recipients
  alter column recipient_role set not null;

alter table public.business_notification_recipients
  drop constraint if exists business_notification_recipients_recipient_role_check;

alter table public.business_notification_recipients
  add constraint business_notification_recipients_recipient_role_check
  check (recipient_role in ('owner', 'cashier'));

comment on column public.business_notification_recipients.recipient_role is
  'NFCMENU 69: owner | cashier. Кассир не получает доступ к кабинету владельца.';

create index if not exists business_bot_link_tokens_business_kind_created_idx
  on public.business_bot_link_tokens (business_id, link_kind, created_at desc);

create index if not exists business_notification_recipients_business_role_active_idx
  on public.business_notification_recipients (business_id, recipient_role)
  where active;

-- ---------------------------------------------------------------------------
-- 2) consume: сохраняет изоляцию 68 + выставляет recipient_role из link_kind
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
  v_other_business uuid;
  v_business_name text;
  v_role text;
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

  v_role := case
    when coalesce(v_token.link_kind, 'owner') = 'cashier' then 'cashier'
    else 'owner'
  end;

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

  v_business_name := left(coalesce(nullif(trim(v_business.name), ''), 'Заведение'), 120);

  -- Правило 68: один active telegram chat — одно заведение.
  select r.business_id
  into v_other_business
  from public.business_notification_recipients r
  where r.channel = 'telegram'
    and r.active = true
    and r.external_chat_id = v_chat
    and r.business_id is distinct from v_token.business_id
  limit 1
  for share;

  if v_other_business is not null then
    raise exception
      'Этот Telegram уже подключён к другому заведению. Сначала отключите предыдущую привязку';
  end if;

  v_label := left(
    coalesce(nullif(trim(coalesce(p_label, '')), ''), nullif(trim(v_token.label), ''), ''),
    80
  );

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
    -- Не понижаем owner → cashier через приглашение кассира.
    update public.business_notification_recipients
    set
      label = case when v_label <> '' then v_label else label end,
      recipient_role = case
        when recipient_role = 'owner' then 'owner'
        when v_role = 'owner' then 'owner'
        else recipient_role
      end
    where id = v_recipient.id;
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
      if exists (
        select 1
        from public.business_notification_recipients r
        where r.channel = 'telegram'
          and r.active = true
          and r.external_chat_id = v_chat
          and r.business_id is distinct from v_token.business_id
      ) then
        raise exception
          'Этот Telegram уже подключён к другому заведению. Сначала отключите предыдущую привязку';
      end if;

      begin
        update public.business_notification_recipients
        set
          active = true,
          linked_at = v_now,
          label = case when v_label <> '' then v_label else label end,
          recipient_role = case
            when recipient_role = 'owner' and v_role = 'cashier' then 'owner'
            else v_role
          end
        where id = v_recipient.id;
        v_recipient_id := v_recipient.id;
      exception
        when unique_violation then
          if exists (
            select 1
            from public.business_notification_recipients r
            where r.channel = 'telegram'
              and r.active = true
              and r.external_chat_id = v_chat
              and r.business_id is distinct from v_token.business_id
          ) then
            raise exception
              'Этот Telegram уже подключён к другому заведению. Сначала отключите предыдущую привязку';
          end if;
          raise;
      end;
    else
      begin
        insert into public.business_notification_recipients (
          business_id,
          channel,
          external_chat_id,
          label,
          active,
          linked_at,
          recipient_role
        )
        values (
          v_token.business_id,
          'telegram',
          v_chat,
          v_label,
          true,
          v_now,
          v_role
        )
        returning id into v_recipient_id;
      exception
        when unique_violation then
          get stacked diagnostics v_constraint = constraint_name;

          if exists (
            select 1
            from public.business_notification_recipients r
            where r.channel = 'telegram'
              and r.active = true
              and r.external_chat_id = v_chat
              and r.business_id is distinct from v_token.business_id
          ) then
            raise exception
              'Этот Telegram уже подключён к другому заведению. Сначала отключите предыдущую привязку';
          end if;

          if v_constraint is not null
             and v_constraint is distinct from 'business_notification_recipients_active_binding_uidx'
             and v_constraint is distinct from 'business_notification_recipients_telegram_chat_active_uidx'
          then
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

  -- Фактическая роль после записи (owner не понижается cashier-приглашением).
  select recipient_role
  into v_role
  from public.business_notification_recipients
  where id = v_recipient_id;

  if v_role is null or v_role not in ('owner', 'cashier') then
    v_role := case
      when coalesce(v_token.link_kind, 'owner') = 'cashier' then 'cashier'
      else 'owner'
    end;
  end if;

  return jsonb_build_object(
    'ok', true,
    'business_id', v_token.business_id,
    'business_name', v_business_name,
    'recipient_id', v_recipient_id,
    'channel', 'telegram',
    'recipient_role', v_role,
    'link_kind', coalesce(v_token.link_kind, 'owner'),
    'already_linked', v_already
  );
end;
$$;

revoke all on function public.consume_business_bot_link_token(text, text, text)
  from public, anon, authenticated;
grant execute on function public.consume_business_bot_link_token(text, text, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- Verify
-- ---------------------------------------------------------------------------
select
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'business_bot_link_tokens'
      and column_name = 'link_kind'
  ) as link_kind_ok,
  exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'business_notification_recipients'
      and column_name = 'recipient_role'
  ) as recipient_role_ok;
