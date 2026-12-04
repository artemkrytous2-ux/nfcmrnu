-- NFCMENU safe-migrations / 68: Telegram — один active chat → одно заведение
-- Аддитивно. Не применять на Production без согласования.
-- Зависит от: 57 recipients, 58 link tokens, 59/67 outbox+enqueue, businesses.name.
--
-- Перед unique-индексом: если есть активные мультипривязки одного telegram chat
-- к разным business_id — миграция СТОПАЕТСЯ (raise) и печатает маскированный список.
-- Автоматически ничего не отключает и не удаляет.

do $$
begin
  if to_regclass('public.business_notification_recipients') is null then
    raise exception 'NFCMENU 68: нет business_notification_recipients — сначала 57';
  end if;
  if to_regclass('public.telegram_order_notification_outbox') is null then
    raise exception 'NFCMENU 68: нет telegram_order_notification_outbox — сначала 59';
  end if;
  if to_regclass('public.orders') is null then
    raise exception 'NFCMENU 68: нет orders';
  end if;
  if to_regclass('public.businesses') is null then
    raise exception 'NFCMENU 68: нет businesses';
  end if;
  if to_regprocedure('public.consume_business_bot_link_token(text, text, text)') is null then
    raise exception 'NFCMENU 68: нет consume_business_bot_link_token — сначала 58';
  end if;
  if to_regprocedure('public.enqueue_telegram_order_notification(uuid, uuid, text)') is null then
    raise exception 'NFCMENU 68: нет enqueue_telegram_order_notification — сначала 59/67';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1) Конфликты: один active telegram chat → >1 business_id
-- ---------------------------------------------------------------------------
do $$
declare
  v_conflict_count integer := 0;
  v_report text := '';
begin
  select count(*)::integer
  into v_conflict_count
  from (
    select r.external_chat_id
    from public.business_notification_recipients r
    where r.channel = 'telegram'
      and r.active = true
    group by r.external_chat_id
    having count(distinct r.business_id) > 1
  ) c;

  if v_conflict_count > 0 then
    select string_agg(
      format(
        'chat=%s businesses=%s',
        case
          when char_length(x.external_chat_id) <= 4 then '****'
          else left(x.external_chat_id, 2) || '…' || right(x.external_chat_id, 2)
        end,
        x.business_ids
      ),
      E'\n'
      order by x.external_chat_id
    )
    into v_report
    from (
      select
        r.external_chat_id,
        string_agg(r.business_id::text, ',' order by r.business_id::text) as business_ids
      from public.business_notification_recipients r
      where r.channel = 'telegram'
        and r.active = true
      group by r.external_chat_id
      having count(distinct r.business_id) > 1
    ) x;

    raise exception
      'NFCMENU 68: найдено % активных Telegram multi-binding. Разрешите вручную, затем повторите миграцию.%',
      v_conflict_count,
      E'\n' || coalesce(v_report, '');
  end if;

  raise notice 'NFCMENU 68: активных multi-binding конфликтов нет — продолжаем.';
end $$;

-- ---------------------------------------------------------------------------
-- 2) Unique: один active telegram chat на всю систему
-- ---------------------------------------------------------------------------
create unique index if not exists business_notification_recipients_telegram_chat_active_uidx
  on public.business_notification_recipients (external_chat_id)
  where active and channel = 'telegram';

comment on index public.business_notification_recipients_telegram_chat_active_uidx is
  'NFCMENU 68: один active Telegram chat_id может быть привязан только к одному заведению.';

-- ---------------------------------------------------------------------------
-- 3) consume_business_bot_link_token — отказ при чужой active-привязке + имя заведения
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

  v_business_name := left(coalesce(nullif(trim(v_business.name), ''), 'Заведение'), 120);

  -- Уже активен у другого заведения — не трогаем чужую привязку.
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
      -- Повторная проверка перед reactivation (гонка с другим бизнесом).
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

      begin
        update public.business_notification_recipients
        set
          active = true,
          linked_at = v_now,
          label = case when v_label <> '' then v_label else label end
        where id = v_recipient.id;
        v_recipient_id := v_recipient.id;
      exception
        when unique_violation then
          -- Чужой active chat (глобальный unique) или гонка — не раскрываем чужое заведение.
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

          -- Гонка по (business, channel, chat) active_binding — как в 58.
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

  return jsonb_build_object(
    'ok', true,
    'business_id', v_token.business_id,
    'business_name', v_business_name,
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
-- 4) enqueue — заказ и recipient обязаны совпадать с p_business_id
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
  v_order_business uuid;
begin
  if p_business_id is null or p_order_id is null then
    raise exception 'Некорректные параметры enqueue';
  end if;
  if v_event <> 'order_created' then
    raise exception 'Некорректный тип события enqueue';
  end if;

  select o.business_id
  into v_order_business
  from public.orders o
  where o.id = p_order_id;

  -- Неверный pairing: не ставим jobs и не валим заказ raise'ом из place_order —
  -- возвращаем 0 (заказ уже создан в той же транзакции только при совпадении id).
  if v_order_business is null or v_order_business is distinct from p_business_id then
    return 0;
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

  if v_count > 0 then
    begin
      perform public.kick_telegram_order_notification_worker();
    exception
      when others then
        null; -- kick optional if 67 not present / pg_net issue
    end;
  end if;

  if p_order_id is not null and (hashtext(p_order_id::text) % 40) = 0 then
    begin
      perform public.cleanup_telegram_order_notification_outbox(14, 30, 500);
    exception
      when others then
        null;
    end;
  end if;

  return v_count;
end;
$$;

revoke all on function public.enqueue_telegram_order_notification(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.enqueue_telegram_order_notification(uuid, uuid, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- 5) Trigger: outbox.business_id == recipient.business_id == order.business_id
-- ---------------------------------------------------------------------------
create or replace function public.telegram_outbox_enforce_business_match()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_recipient_business uuid;
  v_order_business uuid;
begin
  select r.business_id
  into v_recipient_business
  from public.business_notification_recipients r
  where r.id = new.recipient_id;

  if v_recipient_business is null then
    raise exception 'NFCMENU 68: recipient outbox не найден';
  end if;

  if v_recipient_business is distinct from new.business_id then
    raise exception 'NFCMENU 68: outbox.business_id != recipient.business_id';
  end if;

  select o.business_id
  into v_order_business
  from public.orders o
  where o.id = new.order_id;

  if v_order_business is null then
    raise exception 'NFCMENU 68: order outbox не найден';
  end if;

  if v_order_business is distinct from new.business_id then
    raise exception 'NFCMENU 68: outbox.business_id != order.business_id';
  end if;

  return new;
end;
$$;

drop trigger if exists telegram_outbox_enforce_business_match_trg
  on public.telegram_order_notification_outbox;

create trigger telegram_outbox_enforce_business_match_trg
before insert or update of business_id, order_id, recipient_id
on public.telegram_order_notification_outbox
for each row
execute function public.telegram_outbox_enforce_business_match();

revoke all on function public.telegram_outbox_enforce_business_match() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6) Disconnect helper: deactivate + fail pending/processing jobs этого recipient
-- ---------------------------------------------------------------------------
create or replace function public.disconnect_telegram_notification_recipient(
  p_business_id uuid,
  p_recipient_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_rows integer := 0;
begin
  if p_business_id is null or p_recipient_id is null then
    return false;
  end if;

  update public.business_notification_recipients r
  set active = false
  where r.id = p_recipient_id
    and r.business_id = p_business_id
    and r.channel = 'telegram'
    and r.active = true;

  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return false;
  end if;

  update public.telegram_order_notification_outbox q
  set
    status = 'failed',
    claim_token = null,
    processing_started_at = null,
    last_error = left('Получатель отключён', 500),
    updated_at = v_now,
    next_attempt_at = v_now
  where q.recipient_id = p_recipient_id
    and q.business_id = p_business_id
    and q.status in ('pending', 'processing');

  return true;
end;
$$;

revoke all on function public.disconnect_telegram_notification_recipient(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.disconnect_telegram_notification_recipient(uuid, uuid)
  to service_role;

-- ---------------------------------------------------------------------------
-- Verify
-- ---------------------------------------------------------------------------
select
  to_regclass('public.business_notification_recipients') is not null as recipients_ok,
  exists (
    select 1 from pg_indexes
    where schemaname = 'public'
      and indexname = 'business_notification_recipients_telegram_chat_active_uidx'
  ) as telegram_chat_unique_ok,
  to_regprocedure('public.consume_business_bot_link_token(text, text, text)') is not null as consume_ok,
  to_regprocedure('public.enqueue_telegram_order_notification(uuid, uuid, text)') is not null as enqueue_ok,
  to_regprocedure('public.disconnect_telegram_notification_recipient(uuid, uuid)') is not null as disconnect_ok,
  exists (
    select 1 from pg_trigger
    where tgname = 'telegram_outbox_enforce_business_match_trg'
  ) as outbox_trigger_ok;
