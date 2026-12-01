-- Compatibility prelude for self-hosted Postgres.
--
-- The hosted migrations (supabase/migrations) are applied UNCHANGED. They expect a Supabase project underneath:
-- roles, schemas and functions that the Supabase Postgres image already provides (anon/authenticated/service_role,
-- auth.uid(), extensions.*, pg_cron, pg_net, pgmq, vault, pgvector), plus a few tables owned by services that
-- do not run here (GoTrue's auth.users, Storage's buckets and objects). This file supplies only those.
--
-- Rule: nothing in here may change behavior the migrations rely on. It makes tables and functions exist;
-- it does not make decisions. Anything bigger belongs in a classified migration decision, not here.

-- GoTrue's user table, reduced to the columns the migrations read or write.
create table if not exists auth.users (
  id                   uuid primary key default gen_random_uuid(),
  instance_id          uuid,
  aud                  varchar(255) default 'authenticated',
  role                 varchar(255) default 'authenticated',
  email                varchar(255),
  encrypted_password   varchar(255),
  email_confirmed_at   timestamptz,
  raw_app_meta_data    jsonb default '{}'::jsonb,
  raw_user_meta_data   jsonb default '{}'::jsonb,
  created_at           timestamptz default now(),
  updated_at           timestamptz default now(),
  last_sign_in_at      timestamptz,
  banned_until         timestamptz,
  deleted_at           timestamptz
);
-- The Supabase image already has auth.users (without the columns later GoTrue versions add). Add what the migrations use.
alter table auth.users add column if not exists banned_until timestamptz;
alter table auth.users add column if not exists email_confirmed_at timestamptz;

-- The claims of the current request. PostgREST (and so hosted) sets `request.jwt.claims` as one JSON setting; the Rust
-- service does the same per request (`select set_config('request.jwt.claims', ..., true)` after `set local role`).
-- The image ships only the older form of uid/role/email, which read `request.jwt.claim.sub`: replace them with the
-- current definitions, which accept both.
create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim', true), ''),
                  nullif(current_setting('request.jwt.claims', true), ''))::jsonb
$$;
create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid
$$;
create or replace function auth.role() returns text language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
                  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'))::text
$$;
create or replace function auth.email() returns text language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.email', true), ''),
                  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email'))::text
$$;

-- Storage's tables (pictures). Self-hosted keeps pictures on disk; these exist so the migrations apply.
create table if not exists storage.buckets (
  id                 text primary key,
  name               text not null,
  public             boolean default false,
  file_size_limit    bigint,
  allowed_mime_types text[],
  owner              uuid,
  created_at         timestamptz default now(),
  updated_at         timestamptz default now()
);
create table if not exists storage.objects (
  id          uuid primary key default gen_random_uuid(),
  bucket_id   text references storage.buckets (id),
  name        text,
  owner       uuid,
  metadata    jsonb,
  created_at  timestamptz default now(),
  updated_at  timestamptz default now()
);
alter table storage.objects enable row level security;
-- In a real project the postgres role manages these (policies, bucket rows); make it so here too.
alter table storage.buckets owner to postgres;
alter table storage.objects owner to postgres;
grant usage on schema storage to postgres, anon, authenticated, service_role;
grant select, insert, update, delete on storage.buckets, storage.objects to postgres, service_role;
grant select on storage.buckets, storage.objects to authenticated;

-- Realtime's publication, which migrations add tables to when it exists.
do $$ begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
end $$;
