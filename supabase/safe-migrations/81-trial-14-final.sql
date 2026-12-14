-- NFCMENU safe-migrations / 81: trial_14 FINAL (единая миграция с нуля)
-- ============================================================================
-- ПРИМЕНЯТЬ НА PRODUCTION ВМЕСТО 78+79+80, если они ещё НЕ применялись.
-- Если 78/79/80 уже применены — эта миграция идемпотентна (create or replace /
-- drop constraint if exists / create table if not exists).
--
-- Конечное состояние:
--   • plan_code trial_14 + source trial (subscriptions + events)
--   • business_trial_grants (once forever, no DELETE)
--   • trial_14 plan_code immutable
--   • start_business_trial / create_business_with_trial (service_role)
--   • expire_* + sync_business_subscription_coverage (legacy не архивируется)
--   • expire_all_stale_business_subscriptions (Cron)
--   • БЕЗ отдельных trial-триггеров на categories/products
--
-- Зависит от: 51-business-subscriptions, 54-subscription-events, businesses, service_role.

do $$
begin
  if to_regclass('public.businesses') is null then
    raise exception 'NFCMENU 81: нет public.businesses — стоп';
  end if;
  if to_regclass('public.business_subscriptions') is null then
    raise exception 'NFCMENU 81: нет business_subscriptions — сначала 51';
  end if;
  if to_regclass('public.business_subscription_events') is null then
    raise exception 'NFCMENU 81: нет business_subscription_events — сначала 54';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'NFCMENU 81: нет роли service_role — стоп';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'businesses' and column_name = 'is_archived'
  ) then
    raise exception 'NFCMENU 81: нет businesses.is_archived — сначала 25';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'businesses' and column_name = 'kind'
  ) then
    raise exception 'NFCMENU 81: нет businesses.kind — сначала kind-миграция';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- A) CHECK constraints: trial_14
-- ---------------------------------------------------------------------------
alter table public.business_subscriptions
  drop constraint if exists business_subscriptions_plan_code_check;
alter table public.business_subscriptions
  add constraint business_subscriptions_plan_code_check
  check (plan_code in ('month_990', 'months6_5490', 'trial_14'));

alter table public.business_subscriptions
  drop constraint if exists business_subscriptions_plan_amount_check;
alter table public.business_subscriptions
  add constraint business_subscriptions_plan_amount_check
  check (plan_amount_rub in (0, 990, 5490));

alter table public.business_subscriptions
  drop constraint if exists business_subscriptions_plan_duration_check;
alter table public.business_subscriptions
  add constraint business_subscriptions_plan_duration_check
  check (plan_duration_months in (0, 1, 6));

alter table public.business_subscriptions
  drop constraint if exists business_subscriptions_plan_match;
alter table public.business_subscriptions
  add constraint business_subscriptions_plan_match check (
    (plan_code = 'month_990' and plan_amount_rub = 990 and plan_duration_months = 1)
    or (plan_code = 'months6_5490' and plan_amount_rub = 5490 and plan_duration_months = 6)
    or (plan_code = 'trial_14' and plan_amount_rub = 0 and plan_duration_months = 0)
  );

alter table public.business_subscriptions
  drop constraint if exists business_subscriptions_source_check;
alter table public.business_subscriptions
  add constraint business_subscriptions_source_check
  check (source in ('manual', 'robokassa', 'trial'));

drop index if exists public.business_subscriptions_trial_once_per_business_uidx;
create unique index business_subscriptions_trial_once_per_business_uidx
  on public.business_subscriptions (business_id)
  where plan_code = 'trial_14';

alter table public.business_subscription_events
  drop constraint if exists business_subscription_events_plan_code_check;
alter table public.business_subscription_events
  add constraint business_subscription_events_plan_code_check
  check (plan_code is null or plan_code in ('month_990', 'months6_5490', 'trial_14'));

alter table public.business_subscription_events
  drop constraint if exists business_subscription_events_plan_amount_check;
alter table public.business_subscription_events
  add constraint business_subscription_events_plan_amount_check
  check (plan_amount_rub is null or plan_amount_rub in (0, 990, 5490));

alter table public.business_subscription_events
  drop constraint if exists business_subscription_events_plan_duration_check;
alter table public.business_subscription_events
  add constraint business_subscription_events_plan_duration_check
  check (plan_duration_months is null or plan_duration_months in (0, 1, 6));

alter table public.business_subscription_events
  drop constraint if exists business_subscription_events_source_check;
alter table public.business_subscription_events
  add constraint business_subscription_events_source_check
  check (source in ('manual', 'robokassa', 'trial'));

-- ---------------------------------------------------------------------------
-- B) business_trial_grants (once forever)
-- ---------------------------------------------------------------------------
create table if not exists public.business_trial_grants (
  business_id uuid primary key references public.businesses (id) on delete cascade,
  granted_at timestamptz not null default now(),
  granted_by uuid references auth.users (id) on delete set null,
  subscription_id uuid references public.business_subscriptions (id) on delete set null,
  notes text not null default ''
    constraint business_trial_grants_notes_length check (char_length(notes) <= 500)
);

create or replace function public.forbid_business_trial_grants_mutation()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'NFCMENU: business_trial_grants нельзя удалять';
  end if;
  if tg_op = 'UPDATE' then
    if new.business_id is distinct from old.business_id then
      raise exception 'NFCMENU: business_trial_grants.business_id нельзя менять';
    end if;
    if new.granted_at is distinct from old.granted_at then
      raise exception 'NFCMENU: business_trial_grants.granted_at нельзя менять';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists business_trial_grants_immutable on public.business_trial_grants;
create trigger business_trial_grants_immutable
before update or delete on public.business_trial_grants
for each row execute function public.forbid_business_trial_grants_mutation();

alter table public.business_trial_grants enable row level security;

revoke all on table public.business_trial_grants from public, anon, authenticated;
grant select on table public.business_trial_grants to authenticated;
grant select, insert, update on table public.business_trial_grants to service_role;

drop policy if exists "Owner reads own trial grant" on public.business_trial_grants;
create policy "Owner reads own trial grant"
on public.business_trial_grants for select
to authenticated
using (
  business_id = public.current_business_id()
  or public.is_superadmin()
);

-- ---------------------------------------------------------------------------
-- C) trial_14 identity lock
-- ---------------------------------------------------------------------------
create or replace function public.lock_trial_subscription_identity()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if tg_op = 'UPDATE' and old.plan_code = 'trial_14' then
    if new.plan_code is distinct from old.plan_code then
      raise exception 'NFCMENU: plan_code trial_14 нельзя менять';
    end if;
    if new.plan_amount_rub is distinct from old.plan_amount_rub
       or new.plan_duration_months is distinct from old.plan_duration_months then
      raise exception 'NFCMENU: параметры trial_14 нельзя менять';
    end if;
    if new.source is distinct from 'trial' and old.source = 'trial' then
      raise exception 'NFCMENU: source trial нельзя менять';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists business_subscriptions_lock_trial_identity on public.business_subscriptions;
create trigger business_subscriptions_lock_trial_identity
before update on public.business_subscriptions
for each row execute function public.lock_trial_subscription_identity();

-- Убрать trial-only menu triggers, если остались от 79.
drop trigger if exists categories_enforce_subscription_coverage on public.categories;
drop trigger if exists products_enforce_subscription_coverage on public.products;
drop function if exists public.enforce_menu_write_subscription_coverage();

-- ---------------------------------------------------------------------------
-- D) Expire + coverage sync (legacy без grant/подписок НЕ архивируется)
-- ---------------------------------------------------------------------------
create or replace function public.expire_business_subscriptions(p_business_id uuid)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_count integer := 0;
begin
  if p_business_id is null then
    return 0;
  end if;
  update public.business_subscriptions
  set status = 'expired'
  where business_id = p_business_id
    and status = 'active'
    and ends_at <= now();
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.expire_business_subscriptions(uuid) from public, anon, authenticated;
grant execute on function public.expire_business_subscriptions(uuid) to service_role;

create or replace function public.business_requires_subscription_enforcement(p_business_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if p_business_id is null then
    return false;
  end if;
  if exists (select 1 from public.business_trial_grants g where g.business_id = p_business_id) then
    return true;
  end if;
  if exists (select 1 from public.business_subscriptions s where s.business_id = p_business_id) then
    return true;
  end if;
  return false;
end;
$$;

revoke all on function public.business_requires_subscription_enforcement(uuid) from public, anon, authenticated;
grant execute on function public.business_requires_subscription_enforcement(uuid) to service_role;

create or replace function public.business_has_active_coverage(p_business_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  perform public.expire_business_subscriptions(p_business_id);
  return exists (
    select 1
    from public.business_subscriptions s
    where s.business_id = p_business_id
      and s.status = 'active'
      and s.ends_at > now()
  );
end;
$$;

revoke all on function public.business_has_active_coverage(uuid) from public, anon, authenticated;
grant execute on function public.business_has_active_coverage(uuid) to service_role;

create or replace function public.sync_business_subscription_coverage(p_business_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_requires boolean;
  v_active boolean;
  v_archived boolean;
begin
  if p_business_id is null then
    return jsonb_build_object('ok', false, 'status', 'invalid');
  end if;
  if not exists (select 1 from public.businesses b where b.id = p_business_id) then
    return jsonb_build_object('ok', false, 'status', 'missing');
  end if;

  v_requires := public.business_requires_subscription_enforcement(p_business_id);
  v_active := public.business_has_active_coverage(p_business_id);

  if v_requires then
    update public.businesses
    set is_archived = not v_active
    where id = p_business_id
      and is_archived is distinct from (not v_active);
  end if;

  select b.is_archived into v_archived
  from public.businesses b
  where b.id = p_business_id;

  return jsonb_build_object(
    'ok', true,
    'requires_enforcement', v_requires,
    'coverage_active', v_active,
    'is_archived', coalesce(v_archived, false)
  );
end;
$$;

revoke all on function public.sync_business_subscription_coverage(uuid) from public, anon, authenticated;
grant execute on function public.sync_business_subscription_coverage(uuid) to service_role;

create or replace function public.expire_all_stale_business_subscriptions()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_expired integer := 0;
  v_synced integer := 0;
  r record;
begin
  update public.business_subscriptions
  set status = 'expired'
  where status = 'active'
    and ends_at <= now();
  get diagnostics v_expired = row_count;

  for r in
    select distinct s.business_id
    from public.business_subscriptions s
    where s.ends_at > now() - interval '40 days'
    union
    select g.business_id from public.business_trial_grants g
  loop
    perform public.sync_business_subscription_coverage(r.business_id);
    v_synced := v_synced + 1;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'expired_rows', v_expired,
    'synced_businesses', v_synced
  );
end;
$$;

revoke all on function public.expire_all_stale_business_subscriptions() from public, anon, authenticated;
grant execute on function public.expire_all_stale_business_subscriptions() to service_role;

-- ---------------------------------------------------------------------------
-- E) start_business_trial (для существующего business_id)
-- ---------------------------------------------------------------------------
create or replace function public.start_business_trial(
  p_business_id uuid,
  p_actor_user_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_business record;
  v_existing_trial record;
  v_active_paid record;
  v_starts_at timestamptz;
  v_ends_at timestamptz;
  v_sub_id uuid;
  v_event_id uuid;
  v_payment_external_id text;
begin
  if p_business_id is null then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'message', 'Некорректное заведение');
  end if;

  select b.id, b.owner_id, b.status, b.is_blocked, b.is_archived
  into v_business
  from public.businesses b
  where b.id = p_business_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'status', 'missing', 'message', 'Заведение не найдено');
  end if;

  if coalesce(v_business.is_blocked, false) then
    return jsonb_build_object(
      'ok', false, 'status', 'blocked',
      'message', 'Заблокированное заведение нельзя активировать'
    );
  end if;

  if exists (select 1 from public.business_trial_grants g where g.business_id = p_business_id) then
    select s.id, s.starts_at, s.ends_at, s.status
    into v_existing_trial
    from public.business_subscriptions s
    where s.business_id = p_business_id and s.plan_code = 'trial_14'
    order by s.created_at desc
    limit 1;

    return jsonb_build_object(
      'ok', false, 'status', 'already_used',
      'message', 'Пробный период уже использован',
      'subscription_id', v_existing_trial.id,
      'starts_at', v_existing_trial.starts_at,
      'ends_at', v_existing_trial.ends_at,
      'subscription_status', v_existing_trial.status
    );
  end if;

  perform public.expire_business_subscriptions(p_business_id);

  select s.id, s.plan_code, s.ends_at, s.status
  into v_active_paid
  from public.business_subscriptions s
  where s.business_id = p_business_id
    and s.status = 'active'
    and s.ends_at > now()
    and s.plan_code in ('month_990', 'months6_5490')
  limit 1;

  if found then
    return jsonb_build_object(
      'ok', false, 'status', 'active_paid',
      'message', 'У заведения уже есть действующая платная подписка',
      'subscription_id', v_active_paid.id,
      'plan_code', v_active_paid.plan_code,
      'ends_at', v_active_paid.ends_at
    );
  end if;

  v_starts_at := now();
  v_ends_at := v_starts_at + interval '14 days';
  v_payment_external_id := 'trial:' || p_business_id::text;

  begin
    insert into public.business_trial_grants (business_id, granted_by, notes)
    values (p_business_id, p_actor_user_id, 'trial_14');
  exception
    when unique_violation then
      return jsonb_build_object(
        'ok', false, 'status', 'already_used',
        'message', 'Пробный период уже использован'
      );
  end;

  begin
    insert into public.business_subscriptions (
      business_id, plan_code, plan_amount_rub, plan_duration_months,
      starts_at, ends_at, status, source, payment_provider, payment_external_id,
      activation_request_id, notes
    ) values (
      p_business_id, 'trial_14', 0, 0,
      v_starts_at, v_ends_at, 'active', 'trial', 'trial', v_payment_external_id,
      null, 'trial_14'
    )
    returning id into v_sub_id;
  exception
    when unique_violation then
      return jsonb_build_object(
        'ok', false, 'status', 'already_used',
        'message', 'Пробный период уже использован'
      );
  end;

  update public.business_trial_grants
  set subscription_id = v_sub_id
  where business_id = p_business_id;

  insert into public.business_subscription_events (
    business_id, subscription_id, action, plan_code, plan_amount_rub, plan_duration_months,
    prev_starts_at, prev_ends_at, prev_status,
    new_starts_at, new_ends_at, new_status,
    source, payment_provider, payment_external_id, activation_request_id, actor_user_id, notes
  ) values (
    p_business_id, v_sub_id, 'assign', 'trial_14', 0, 0,
    null, null, null,
    v_starts_at, v_ends_at, 'active',
    'trial', 'trial', v_payment_external_id, null, p_actor_user_id, 'trial_14'
  )
  returning id into v_event_id;

  update public.businesses
  set status = 'active', is_archived = false
  where id = p_business_id;

  return jsonb_build_object(
    'ok', true,
    'already_applied', false,
    'subscription_id', v_sub_id,
    'event_id', coalesce(v_event_id::text, ''),
    'business_id', p_business_id,
    'plan_code', 'trial_14',
    'starts_at', v_starts_at,
    'ends_at', v_ends_at,
    'status', 'active',
    'source', 'trial',
    'grant_recorded', true
  );
end;
$$;

revoke all on function public.start_business_trial(uuid, uuid) from public, anon, authenticated;
grant execute on function public.start_business_trial(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- F) Атомарное создание заведения + trial (одна транзакция)
--    При любой ошибке после INSERT business — ROLLBACK всей операции.
-- ---------------------------------------------------------------------------
create or replace function public.create_business_with_trial(
  p_name text,
  p_slug text,
  p_kind text,
  p_actor_user_id uuid default null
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
begin
  v_name := nullif(trim(coalesce(p_name, '')), '');
  v_slug := nullif(trim(lower(coalesce(p_slug, ''))), '');
  v_kind := nullif(trim(coalesce(p_kind, '')), '');

  if v_name is null or char_length(v_name) > 120 then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'message', 'Некорректное название');
  end if;
  if v_slug is null or v_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'message', 'Некорректный адрес страницы');
  end if;
  if v_kind is null or char_length(v_kind) > 40 then
    return jsonb_build_object('ok', false, 'status', 'invalid', 'message', 'Некорректный тип сайта');
  end if;

  begin
    insert into public.businesses (
      name, slug, status, owner_id, kind, is_blocked, is_archived
    ) values (
      v_name, v_slug, 'draft', null, v_kind, false, true
    )
    returning id into v_business_id;
  exception
    when unique_violation then
      return jsonb_build_object(
        'ok', false, 'status', 'invalid',
        'message', 'Такой адрес страницы уже занят'
      );
  end;

  -- Атомарно: если trial не удался — exception откатит и INSERT business.
  v_trial := public.start_business_trial(v_business_id, p_actor_user_id);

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

revoke all on function public.create_business_with_trial(text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.create_business_with_trial(text, text, text, uuid) to service_role;

-- ПРОВЕРКА
select
  '81-trial-14-final' as migration,
  to_regclass('public.business_trial_grants') is not null as grants_ok,
  to_regprocedure('public.start_business_trial(uuid,uuid)') is not null as start_ok,
  to_regprocedure('public.create_business_with_trial(text,text,text,uuid)') is not null as create_ok,
  to_regprocedure('public.expire_all_stale_business_subscriptions()') is not null as expire_all_ok,
  to_regprocedure('public.enforce_menu_write_subscription_coverage()') is null as no_menu_trial_triggers;
