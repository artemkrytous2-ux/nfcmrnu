-- NFCMENU READ-ONLY preflight (Production)
-- ============================================================================
-- Перед применением 82-register-owner-business-with-trial.sql убедитесь, что
-- на public.businesses есть UNIQUE по slug и по owner_id (или эквивалентный
-- unique index, в т.ч. partial WHERE owner_id IS NOT NULL).
--
-- Этот файл НИЧЕГО не меняет: только SELECT.
-- Не запускайте через миграционный пайплайн как DDL — только вручную в SQL Editor.

-- 1) UNIQUE-ограничения (pg_constraint)
select
  c.conname as constraint_name,
  pg_get_constraintdef(c.oid) as definition
from pg_constraint c
join pg_class rel on rel.oid = c.conrelid
join pg_namespace nsp on nsp.oid = rel.relnamespace
where nsp.nspname = 'public'
  and rel.relname = 'businesses'
  and c.contype = 'u'
order by c.conname;

-- 2) Unique-индексы (включая partial, например businesses_owner_id_key)
select
  i.indexname,
  i.indexdef
from pg_indexes i
where i.schemaname = 'public'
  and i.tablename = 'businesses'
  and i.indexdef ilike 'CREATE UNIQUE INDEX%'
  and (
    i.indexdef ilike '%(slug)%'
    or i.indexdef ilike '%(owner_id)%'
    or i.indexdef ilike '% owner_id %'
    or i.indexdef ilike '% slug %'
  )
order by i.indexname;

-- 3) Сводка: готовы ли ограничения для безопасной регистрации
with uniq as (
  select
    exists (
      select 1
      from pg_constraint c
      join pg_class rel on rel.oid = c.conrelid
      join pg_namespace nsp on nsp.oid = rel.relnamespace
      where nsp.nspname = 'public'
        and rel.relname = 'businesses'
        and c.contype = 'u'
        and pg_get_constraintdef(c.oid) ilike '%(slug)%'
    )
    or exists (
      select 1
      from pg_indexes i
      where i.schemaname = 'public'
        and i.tablename = 'businesses'
        and i.indexdef ilike 'CREATE UNIQUE INDEX%'
        and i.indexdef ilike '%(slug)%'
    ) as slug_unique_ok,
    exists (
      select 1
      from pg_constraint c
      join pg_class rel on rel.oid = c.conrelid
      join pg_namespace nsp on nsp.oid = rel.relnamespace
      where nsp.nspname = 'public'
        and rel.relname = 'businesses'
        and c.contype = 'u'
        and pg_get_constraintdef(c.oid) ilike '%(owner_id)%'
    )
    or exists (
      select 1
      from pg_indexes i
      where i.schemaname = 'public'
        and i.tablename = 'businesses'
        and i.indexdef ilike 'CREATE UNIQUE INDEX%'
        and i.indexdef ilike '%(owner_id)%'
    ) as owner_id_unique_ok
)
select
  slug_unique_ok,
  owner_id_unique_ok,
  (slug_unique_ok and owner_id_unique_ok) as ready_for_migration_82
from uniq;
