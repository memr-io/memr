-- First-run setup of the self-hosted database: what a Supabase project would already have underneath the hosted
-- migrations (roles, schemas, privileges), so that those migrations apply unchanged. Mirrors the Supabase Postgres image
-- (read from public.ecr.aws/supabase/postgres:17.12.0.000). The rest (auth.users, storage tables, auth.uid()...) is
-- db/prelude.sql, applied together with the migrations.
--
-- Roles: anon, authenticated and service_role are what row-level security and the grants in the migrations name. Nobody logs
-- in as them: the service connects once and switches to `authenticated` per request (set local role), like PostgREST.
create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;

create schema if not exists extensions;
create schema if not exists auth;
create schema if not exists storage;
create schema if not exists realtime;
grant usage on schema extensions, auth to anon, authenticated, service_role;

-- Hosted objects are created by `postgres`, and RLS (not grants) is what protects them: this is the Supabase default.
alter default privileges for role postgres in schema public grant all on tables to postgres, anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on sequences to postgres, anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on functions to postgres, anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;

-- `vector` lives in the `extensions` schema in hosted (create extension ... with schema extensions): keep it resolvable.
alter role postgres set search_path = "$user", public, extensions;
