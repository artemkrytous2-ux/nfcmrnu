-- NFCMENU safe-migrations / 82: самостоятельная регистрация владельца + trial_14
-- ============================================================================
-- Аддитивно к 81-trial-14-final.sql (не переписывает 81).
-- Новая RPC: public.register_owner_business_with_trial(...)
--   • только service_role
--   • owner_id обязателен (auth.users id) — клиентский owner_id не доверяем (передаёт сервер)
--   • один business на владельца
--   • reserved slug + unique slug
--   • атомарно: business + start_business_trial (откат при ошибке)
--
-- Зависит от: 81 (start_business_trial, business_trial_grants), businesses, service_role.

do $$
begin
  if to_regclass('public.businesses') is null then
    raise exception 'NFCMENU 82: нет public.businesses — стоп';
  end if;
  if to_regprocedure('public.start_business_trial(uuid,uuid)') is null then
    raise exception 'NFCMENU 82: нет start_business_trial — сначала 81-trial-14-final.sql';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'NFCMENU 82: нет роли service_role — стоп';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'businesses' and column_name = 'owner_id'
  ) then
    raise exception 'NFCMENU 82: нет businesses.owner_id — стоп';
  end if;
end $$;

create or replace function public.register_owner_business_with_trial(
  p_name text,
  p_slug text,
  p_kind text,
  p_owner_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_name text;
  v_slug text;
  v_kind text;
  v_business_id uuid;
  v_trial jsonb;
  v_reserved text[] := array[
    'admin', 'api', 'app', 'assets', 'auth', 'callback', 'cashier', 'connection-leads',
    'demo', 'docs', 'ftp', 'health', 'home', 'internal', 'invite', 'kassa', 'login',
    'm', 'mail', 'nfcmenu', 'null', 'owner', 'preview', 'public', 'recover', 'register',
    'reset', 'root', 'sb', 'signup', 'static', 'status', 'superadmin', 'support',
    'telegram', 'test', 'try', 'undefined', 'webhook', 'www', 'www2'
  ];
begin
  if p_owner_user_id is null then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'message', 'Не указан владелец');
  end if;

  if not exists (select 1 from auth.users u where u.id = p_owner_user_id) then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'message', 'Пользователь не найден');
  end if;

  if exists (
    select 1 from public.businesses b where b.owner_id = p_owner_user_id
  ) then
    return jsonb_build_object(
      'ok', false,
      'status', 'already_has_business',
      'message', 'У этого аккаунта уже есть заведение'
    );
  end if;

  v_name := nullif(trim(coalesce(p_name, '')), '');
  v_slug := nullif(trim(lower(coalesce(p_slug, ''))), '');
  v_kind := nullif(trim(coalesce(p_kind, '')), '');

  if v_name is null or char_length(v_name) > 120 then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'message', 'Некорректное название');
  end if;
  if v_slug is null
     or char_length(v_slug) < 2
     or char_length(v_slug) > 48
     or v_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'message', 'Некорректный адрес страницы');
  end if;
  if v_slug = any (v_reserved) then
    return jsonb_build_object('ok', false, 'status', 'reserved', 'message', 'Этот адрес зарезервирован');
  end if;
  if v_kind is null or v_kind not in ('food', 'beauty', 'repair', 'catalog') then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'message', 'Некорректный тип сайта');
  end if;

  begin
    insert into public.businesses (
      name, slug, status, owner_id, kind, is_blocked, is_archived
    ) values (
      v_name, v_slug, 'draft', p_owner_user_id, v_kind, false, true
    )
    returning id into v_business_id;
  exception
    when unique_violation then
      -- INSERT в этом блоке откатан; различаем конфликт владельца и slug.
      if exists (
        select 1 from public.businesses b where b.owner_id = p_owner_user_id
      ) then
        return jsonb_build_object(
          'ok', false,
          'status', 'already_has_business',
          'message', 'У этого аккаунта уже есть заведение'
        );
      end if;
      if exists (
        select 1 from public.businesses b where b.slug = v_slug
      ) then
        return jsonb_build_object(
          'ok', false,
          'status', 'slug_taken',
          'message', 'Такой адрес страницы уже занят'
        );
      end if;
      return jsonb_build_object(
        'ok', false,
        'status', 'slug_taken',
        'message', 'Такой адрес страницы уже занят'
      );
  end;

  v_trial := public.start_business_trial(v_business_id, p_owner_user_id);

  if coalesce((v_trial ->> 'ok')::boolean, false) is not true then
    raise exception 'NFCMENU_TRIAL_FAILED:%', coalesce(v_trial ->> 'status', 'error')
      using errcode = 'P0001';
  end if;

  return jsonb_build_object(
    'ok', true,
    'business_id', v_business_id,
    'name', v_name,
    'slug', v_slug,
    'kind', v_kind,
    'owner_id', p_owner_user_id,
    'status', 'active',
    'is_archived', false,
    'subscription_id', v_trial ->> 'subscription_id',
    'plan_code', 'trial_14',
    'starts_at', v_trial ->> 'starts_at',
    'ends_at', v_trial ->> 'ends_at',
    'days_remaining', greatest(
      0,
      ceil(extract(epoch from ((v_trial ->> 'ends_at')::timestamptz - now())) / 86400.0)::int
    )
  );
exception
  when others then
    if sqlerrm like 'NFCMENU_TRIAL_FAILED:%' then
      return jsonb_build_object(
        'ok', false,
        'status', split_part(sqlerrm, ':', 2),
        'message', 'Не удалось выдать пробный период — заведение не создано'
      );
    end if;
    raise;
end;
$$;

revoke all on function public.register_owner_business_with_trial(text, text, text, uuid)
  from public, anon, authenticated;
grant execute on function public.register_owner_business_with_trial(text, text, text, uuid)
  to service_role;

-- ПРОВЕРКА
select
  '82-register-owner-business-with-trial' as migration,
  to_regprocedure('public.register_owner_business_with_trial(text,text,text,uuid)') is not null as register_ok,
  to_regprocedure('public.create_business_with_trial(text,text,text,uuid)') is not null as create_superadmin_ok;
