-- The roles and schemas of a database, before any migration runs.
--
-- Run once per environment, by a superuser, in the database the services
-- use. It can be run again: it changes nothing that is already there.
--
--   psql "$SUPERUSER_URL" -v ON_ERROR_STOP=1 -f deploy/sql/bootstrap.sql
--
-- There is no password in this file. A role that logs in is created without
-- one, so it cannot log in until the environment gives it one:
--
--   alter role hk_core_app password '...';
--
-- Each service has two roles (ADR 0004):
--   hk_<service>_owner  owns the service's schema and tables; cannot log in.
--   hk_<service>_app    what the service logs in as; owns nothing, so
--                       row-level security applies to everything it does.
-- hk_migrator logs in to run migrations, and works as the owner of the
-- schema it is migrating (set role). It is the only way to become an owner.
--
-- The product generator adds a block per product below core's.

do $$ begin
  create role hk_migrator login;
exception when duplicate_object then null;
end $$;

-- core
do $$ begin
  create role hk_core_owner nologin;
exception when duplicate_object then null;
end $$;
do $$ begin
  create role hk_core_app login;
exception when duplicate_object then null;
end $$;
grant hk_core_owner to hk_migrator;
create schema if not exists core authorization hk_core_owner;
grant usage on schema core to hk_core_app;
alter default privileges for role hk_core_owner in schema core
  grant select, insert, update, delete on tables to hk_core_app;
alter default privileges for role hk_core_owner in schema core
  grant usage, select on sequences to hk_core_app;

-- Nothing of ours lives in "public", and nobody may put anything there.
revoke all on schema public from public;
