-- memr baseline schema. One file that replaces the 48 incremental migrations the hosted service grew; later changes are new files.
-- Applied after db/prelude.sql (which plays the part of Supabase's auth, storage and realtime) and before db/selfhost.sql.
-- Generated 2026-12-01 from the migrations by pg_dump of the public and private schemas, plus what pg_dump of those cannot carry
-- (extensions, the queue, the sign-up trigger, the realtime publication, settings rows). It holds the core data model only: no billing, beta, admin,
-- blog, email or abuse-protection tables or functions (the hosted service adds those in its own migrations).

create extension if not exists pgcrypto with schema extensions;
create extension if not exists vector with schema extensions;
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;
create extension if not exists pgmq;

-- The dump below lists each object's grants from an empty start, so drop the image's default grants while it loads; the dump
-- puts the same defaults back at its end.
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated, service_role;

--
-- PostgreSQL database dump
--


-- Dumped from database version 17.12
-- Dumped by pg_dump version 17.12

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: private; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA private;


--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA IF NOT EXISTS public;


--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA public IS 'standard public schema';


--
-- Name: can_read(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.can_read(g uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select private.is_member(g) and private.namespace_state(g) in ('active', 'read_only')
$$;


--
-- Name: can_see(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.can_see(g uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select private.is_member(g) and private.namespace_state(g) in ('active', 'read_only', 'export_only')
$$;


--
-- Name: can_write(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.can_write(g uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select coalesce(private.member_role(g) in ('owner', 'admin', 'member'), false) and private.namespace_state(g) = 'active'
$$;


--
-- Name: count_write(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.count_write(g uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare cap int; used int; m date := date_trunc('month', now())::date;
begin
  if coalesce(current_setting('memr.exempt_quota', true), '') = 'on' and private.is_trusted() then return; end if;
  cap := (private.namespace_setting(g, 'write_cap_month') #>> '{}')::int;
  if cap is not null and cap <= 0 then
    raise exception 'write cap reached for this month (0 writes allowed); upgrade the plan';
  end if;
  insert into private.write_counters (namespace_id, month, writes) values (g, m, 1)
  on conflict (namespace_id, month) do update set writes = private.write_counters.writes + 1
    where cap is null or private.write_counters.writes < cap
  returning writes into used;
  if used is null then
    raise exception 'write cap reached for this month (% writes); upgrade the plan or wait for next month', cap;
  end if;
end $$;


--
-- Name: embed_model(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.embed_model() RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select coalesce(private.setting('embedding.model') #>> '{}', 'gte-small')
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: entry; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.entry (
    namespace_id uuid NOT NULL,
    id text NOT NULL,
    kind text NOT NULL,
    type text NOT NULL,
    title text NOT NULL,
    summary text DEFAULT ''::text NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    lane text,
    importance smallint DEFAULT 6 NOT NULL,
    start_date text,
    start_prec text,
    end_date text,
    end_prec text,
    ongoing boolean DEFAULT false NOT NULL,
    sort_start date,
    sort_end date,
    date_status text DEFAULT 'needs_date'::text NOT NULL,
    parent_id text,
    confidence text DEFAULT 'confirmed'::text NOT NULL,
    source text DEFAULT ''::text NOT NULL,
    visibility text DEFAULT 'private'::text NOT NULL,
    sensitive boolean DEFAULT false NOT NULL,
    deleted boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    updated_by uuid,
    fts tsvector GENERATED ALWAYS AS (to_tsvector('english'::regconfig, ((((((title || ' '::text) || summary) || ' '::text) || body) || ' '::text) || COALESCE((data ->> 'tags'::text), ''::text)))) STORED,
    private_to uuid,
    CONSTRAINT entry_confidence_check CHECK ((confidence = ANY (ARRAY['confirmed'::text, 'inferred'::text, 'unknown'::text]))),
    CONSTRAINT entry_date_status_check CHECK ((date_status = ANY (ARRAY['exact'::text, 'needs_date'::text, 'good_enough'::text]))),
    CONSTRAINT entry_importance_check CHECK (((importance >= 1) AND (importance <= 10))),
    CONSTRAINT entry_kind_check CHECK ((kind = ANY (ARRAY['event'::text, 'note'::text]))),
    CONSTRAINT entry_visibility_check CHECK ((visibility = ANY (ARRAY['private'::text, 'family'::text, 'public'::text])))
);


--
-- Name: embed_text(public.entry); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.embed_text(e public.entry) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select trim(regexp_replace(
    e.title || '. ' || e.summary || ' ' || left(e.body, coalesce(private.int_setting('embedding.body_chars'), 2000))
      || ' [' || e.type
      || case when e.start_date is not null then ', ' || left(e.start_date, 4) else '' end
      || coalesce((select ', ' || string_agg(t, ', ') from jsonb_array_elements_text(
            case when jsonb_typeof(e.data -> 'tags') = 'array' then e.data -> 'tags' else '[]'::jsonb end) t), '')
      || ']', '\s+', ' ', 'g'))
$$;


--
-- Name: embeddable(public.entry); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.embeddable(e public.entry) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select not e.deleted
     and coalesce((private.namespace_setting(e.namespace_id, 'embeddings') #>> '{}')::boolean, true)
     and case when jsonb_typeof(e.data -> 'embed') = 'boolean' then (e.data ->> 'embed')::boolean
              else e.kind = 'event' or e.type not in ('todo', 'scratch') end
$$;


--
-- Name: embedding_enqueue_missing(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.embedding_enqueue_missing(p_namespace uuid DEFAULT NULL::uuid) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare n int;
begin
  with missing as (
    select e.namespace_id, e.id from public.entry e
    where (p_namespace is null or e.namespace_id = p_namespace or e.namespace_id in (select id from public.namespaces where scope_namespace_id = p_namespace))
      and private.embeddable(e)
      and not exists (select 1 from public.embedding em
                      where em.namespace_id = e.namespace_id and em.entry_id = e.id and em.model = private.embed_model()
                        and em.text_hash = md5(private.embed_text(e))))
  select count(*) into n from missing m, lateral pgmq.send('embedding_jobs', jsonb_build_object('g', m.namespace_id, 'e', m.id));
  return n;
end $$;


--
-- Name: embedding_kick(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.embedding_kick() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare u text; s text;
begin
  if not exists (select 1 from pg_extension where extname = 'supabase_vault')
     or not exists (select 1 from pg_extension where extname = 'pg_net') then return; end if;
  execute $q$select (select decrypted_secret from vault.decrypted_secrets where name = 'embed_url'),
                    (select decrypted_secret from vault.decrypted_secrets where name = 'embed_secret')$q$ into u, s;
  if u is null or s is null then return; end if;
  if coalesce((select queue_length from pgmq.metrics('embedding_jobs')), 0) = 0 then return; end if;
  execute 'select net.http_post(url := $1, headers := $2, body := $3::jsonb)'
    using u, jsonb_build_object('content-type', 'application/json', 'x-embed-secret', s), '{}';
end $_$;


--
-- Name: entry_unchanged(public.entry, public.entry); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.entry_unchanged(o public.entry, n public.entry) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  select (to_jsonb(o) - 'fts' - 'updated_at' - 'updated_by') = (to_jsonb(n) - 'fts' - 'updated_at' - 'updated_by')
$$;


--
-- Name: entry_visible(uuid, text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.entry_visible(ns uuid, eid text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select not exists (select 1 from public.entry e
                      where e.namespace_id = ns and e.id = eid and e.private_to is not null
                        and e.private_to is distinct from auth.uid())
$$;


--
-- Name: handle_new_user(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.handle_new_user() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare gid uuid;
begin
  perform private.set_user_plan(new.id, 'none');
  insert into public.namespaces (name, kind, owner_user_id, plan, billing_owner, created_by)
  values ('Private', 'private', new.id, 'none', new.id, new.id) returning id into gid;
  insert into public.namespace_members (namespace_id, user_id, role) values (gid, new.id, 'owner');
  return new;
end $$;


--
-- Name: has_content(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.has_content(g uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select exists (select 1 from public.entry where namespace_id = g)
      or exists (select 1 from public.history where namespace_id = g)
$$;


--
-- Name: history_actor(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.history_actor() RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select case when private.is_trusted() and coalesce(current_setting('memr.actor', true), '') <> ''
              then current_setting('memr.actor', true)
              when auth.uid() is not null then 'user:' || auth.uid()::text
              else 'service' end
$$;


--
-- Name: history_batch(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.history_batch() RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select case when private.is_trusted() and coalesce(current_setting('memr.batch', true), '') <> ''
              then current_setting('memr.batch', true)
              else 'tx-' || txid_current()::text end
$$;


--
-- Name: history_reason(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.history_reason() RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select nullif(left(current_setting('memr.reason', true), 300), '')
$$;


--
-- Name: int_setting(text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.int_setting(k text) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select (value #>> '{}')::int from private.settings where key = k
$$;


--
-- Name: is_member(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.is_member(g uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select exists (select 1 from public.namespace_members where namespace_id = g and user_id = auth.uid())
$$;


--
-- Name: is_trusted(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.is_trusted() RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select coalesce(nullif(current_setting('role', true), 'none'), 'postgres') in ('postgres', 'service_role', 'supabase_admin')
$$;


--
-- Name: kind_allowed(uuid, text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.kind_allowed(g uuid, t text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select coalesce((select (a ? 'all') or (a ? t) from (select private.namespace_setting(g, 'allowed_kinds') as a) s), false)
$$;


--
-- Name: kind_cap(uuid, text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.kind_cap(g uuid, t text) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select (private.namespace_setting(g, 'kind_caps') ->> t)::int
$$;


--
-- Name: link_pair_ok(uuid, uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.link_pair_ok(g uuid, tg uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select g = tg or coalesce(current_setting('memr.moving', true), '') = 'on'
$$;


--
-- Name: member_role(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.member_role(g uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select role from public.namespace_members where namespace_id = g and user_id = auth.uid()
$$;


--
-- Name: namespace_allowance(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.namespace_allowance(u uuid) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select jsonb_build_object(
    'plan', private.user_plan(u),
    'cap', (select (value #>> '{}')::int from private.plan_settings where plan = private.user_plan(u) and key = 'namespace_cap'),
    'owned', (select count(*) from public.namespaces where owner_user_id = u)::int)
$$;


--
-- Name: namespace_plan(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.namespace_plan(g uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select coalesce(gr.plan, p.plan)
  from public.namespaces gr left join public.namespaces p on p.id = gr.scope_namespace_id
  where gr.id = g
$$;


--
-- Name: namespace_setting(uuid, text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.namespace_setting(g uuid, k text) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v jsonb; gr public.namespaces; v_plan text; v_key text := k;
begin
  select value into v from private.namespace_overrides where namespace_id = g and key = k;
  if v is not null then return v; end if;
  select * into gr from public.namespaces where id = g;
  if not found then return null; end if;
  if gr.scope_namespace_id is not null then
    select plan into v_plan from public.namespaces where id = gr.scope_namespace_id;
    if k = 'write_cap_month' then v_key := 'scoped_private_write_cap_month'; end if;
  else
    v_plan := gr.plan;
  end if;
  return (select value from private.plan_settings where plan = v_plan and key = v_key);
end $$;


--
-- Name: namespace_state(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.namespace_state(g uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select case when gr.scope_namespace_id is null then gr.state
              when private.severity(p.state) > private.severity(gr.state) then p.state
              else gr.state end
  from public.namespaces gr left join public.namespaces p on p.id = gr.scope_namespace_id
  where gr.id = g
$$;


--
-- Name: namespace_usage(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.namespace_usage(g uuid) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select jsonb_build_object(
    'writes_month', coalesce((select writes from private.write_counters
                              where namespace_id = g and month = date_trunc('month', now())::date), 0),
    'write_cap', (private.namespace_setting(g, 'write_cap_month') #>> '{}')::int,
    'entries', (select count(*) from public.entry where namespace_id = g and not deleted)::int,
    'last_write', (select max(updated_at) from public.entry where namespace_id = g))
$$;


--
-- Name: only_author_cleared(public.entry, public.entry); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.only_author_cleared(o public.entry, n public.entry) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  select (o.created_by is distinct from n.created_by or o.updated_by is distinct from n.updated_by)
     and (o.created_by is not distinct from n.created_by or n.created_by is null)
     and (o.updated_by is not distinct from n.updated_by or n.updated_by is null)
     and (to_jsonb(o) - 'fts' - 'created_by' - 'updated_by') = (to_jsonb(n) - 'fts' - 'created_by' - 'updated_by')
$$;


--
-- Name: plan_floor(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.plan_floor(u uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$ select 'none'::text $$;


--
-- Name: plan_rank(text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.plan_rank(p text) RETURNS integer
    LANGUAGE sql IMMUTABLE
    AS $$ select case p when 'team' then 3 when 'family' then 2 when 'personal' then 1 else 0 end $$;


--
-- Name: raise_user_plan(uuid, text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.raise_user_plan(u uuid, p text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if private.plan_rank(p) > private.plan_rank(private.user_plan(u)) then perform private.set_user_plan(u, p); end if;
end $$;


--
-- Name: require_reason(text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.require_reason(p_reason text) RETURNS text
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO ''
    AS $$
begin
  if p_reason is null or length(trim(p_reason)) = 0 then raise exception 'a reason is required'; end if;
  return trim(p_reason);
end $$;


--
-- Name: resolve_wikilink(uuid, text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.resolve_wikilink(p_namespace uuid, p_target text) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select coalesce(
    (select e.id from public.entry e where e.namespace_id = p_namespace and e.id = btrim(p_target) and not e.deleted),
    (select min(e.id) from public.entry e where e.namespace_id = p_namespace and not e.deleted and lower(e.title) = lower(btrim(p_target))
       having count(*) = 1))
$$;


--
-- Name: seats_used(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.seats_used(g uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$ select (select count(*) from public.namespace_members where namespace_id = g)::int $$;


--
-- Name: seed_lanes(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.seed_lanes(p_namespace uuid) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  insert into public.lane (namespace_id, key, label, position, builtin)
  select p_namespace, v.key, v.label, v.pos, true
  from (values ('life', 'Life', 0), ('home', 'Homes', 1), ('education', 'School', 2), ('career', 'Career', 3),
               ('relationship', 'Relationships', 4), ('band', 'Bands', 5), ('travel', 'Travel', 6), ('other', 'Other', 7)) as v(key, label, pos)
  on conflict do nothing
$$;


--
-- Name: set_user_plan(uuid, text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.set_user_plan(u uuid, p text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare f text := private.plan_floor(u);
begin
  if private.plan_rank(f) > private.plan_rank(p) then p := f; end if;
  insert into private.user_plans (user_id, plan) values (u, p)
  on conflict (user_id) do update set plan = excluded.plan, updated_at = now();
end $$;


--
-- Name: setting(text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.setting(k text) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select value from private.settings where key = k
$$;


--
-- Name: severity(text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.severity(s text) RETURNS integer
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  select case s when 'active' then 0 when 'read_only' then 1 when 'export_only' then 2
                when 'hidden' then 3 when 'deleted' then 4 end
$$;


--
-- Name: status_only_change(public.entry, public.entry); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.status_only_change(o public.entry, n public.entry) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  select (to_jsonb(o) - 'fts' - 'updated_at' - 'updated_by' - 'data') = (to_jsonb(n) - 'fts' - 'updated_at' - 'updated_by' - 'data')
     and (o.data - 'status') = (n.data - 'status')
$$;


--
-- Name: sync_mentions(uuid, text[]); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.sync_mentions(p_namespace uuid, p_ids text[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if coalesce(array_length(p_ids, 1), 0) = 0 then return; end if;
  delete from public.link k
  where k.namespace_id = p_namespace and k.role = 'mention' and k.from_id = any(p_ids)
    and not exists (select 1 from private.wanted_mentions(p_namespace, p_ids) w
                    where w.from_id = k.from_id and w.to_id = k.to_id and k.to_namespace_id = p_namespace);
  insert into public.link (namespace_id, from_id, to_namespace_id, to_id, role)
  select p_namespace, w.from_id, p_namespace, w.to_id, 'mention' from private.wanted_mentions(p_namespace, p_ids) w
  where not exists (select 1 from public.link k where k.namespace_id = p_namespace and k.from_id = w.from_id and k.to_namespace_id = p_namespace
                      and k.to_id = w.to_id and k.role = 'mention');
end $$;


--
-- Name: tg_embedding_guard(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_embedding_guard() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare e public.entry;
begin
  select * into e from public.entry where namespace_id = new.namespace_id and id = new.entry_id;
  if not found or not private.embeddable(e) then return null; end if;
  return new;
end $$;


--
-- Name: tg_entry_before(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_entry_before() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare trusted boolean := private.is_trusted();
begin
  if tg_op = 'UPDATE' and private.only_author_cleared(old, new) then return new; end if;
  if tg_op = 'INSERT' and not trusted and not private.can_write(new.namespace_id) then
    raise exception 'new row violates row-level security policy for table "entry"' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    if new.namespace_id is distinct from old.namespace_id then
      if coalesce(current_setting('memr.moving', true), '') <> 'on' then
        raise exception 'an entry cannot change namespace; use move_entries_to_namespace';
      end if;
    end if;
    if private.entry_unchanged(old, new) then return new; end if;
    new.created_at := old.created_at;
    new.created_by := old.created_by;
  else
    new.created_by := case when trusted then coalesce(new.created_by, auth.uid()) else auth.uid() end;
    if not trusted then new.created_at := now(); end if;
  end if;
  if not (trusted and coalesce(current_setting('memr.exempt_quota', true), '') = 'on') then
    new.updated_at := now();
  end if;
  new.updated_by := coalesce(auth.uid(), new.updated_by);

  if not private.kind_allowed(new.namespace_id, case when new.kind = 'event' then 'event' else new.type end) then
    raise exception 'the % plan does not allow "%" entries in this namespace',
      coalesce(private.namespace_plan(new.namespace_id), 'current'), case when new.kind = 'event' then 'event' else new.type end;
  end if;
  if tg_op = 'INSERT' or not private.status_only_change(old, new) then
    perform private.count_write(new.namespace_id);
  end if;
  return new;
end $$;


--
-- Name: tg_entry_embed_enqueue(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_entry_embed_enqueue() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not private.embeddable(new) then return new; end if;
  if tg_op = 'UPDATE'
     and private.embed_text(new) is not distinct from private.embed_text(old)
     and private.embeddable(old) then return new; end if;
  perform pgmq.send('embedding_jobs', jsonb_build_object('g', new.namespace_id, 'e', new.id));
  return new;
end $$;


--
-- Name: tg_entry_history(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_entry_history() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare act text;
begin
  if coalesce(current_setting('memr.purging', true), '') = 'on' and private.is_trusted() then return new; end if;
  if tg_op = 'UPDATE' and (private.entry_unchanged(old, new) or private.only_author_cleared(old, new)) then return new; end if;
  act := case when tg_op = 'INSERT' then 'create'
              when new.namespace_id is distinct from old.namespace_id then 'move'
              when new.deleted and not old.deleted then 'delete'
              else 'update' end;
  if private.is_trusted() and coalesce(current_setting('memr.action', true), '') <> '' then
    act := current_setting('memr.action', true);
  end if;
  insert into public.history (namespace_id, actor, action, tbl, row_id, batch_id, reason, before, after, private_to)
  values (new.namespace_id, private.history_actor(), act, case when new.kind = 'event' then 'event' else 'entity' end,
          new.id, private.history_batch(), private.history_reason(),
          case when tg_op = 'UPDATE' then to_jsonb(old) - 'fts' end, to_jsonb(new) - 'fts',
          case when tg_op = 'UPDATE' then coalesce(new.private_to, old.private_to) else new.private_to end);
  return new;
end $$;


--
-- Name: tg_entry_kind_cap(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_entry_kind_cap() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare cap int; used int;
begin
  if new.kind <> 'note' or new.deleted then return new; end if;
  if tg_op = 'UPDATE' and not old.deleted and old.kind = new.kind and old.type = new.type then return new; end if;
  if coalesce(current_setting('memr.exempt_quota', true), '') = 'on' and private.is_trusted() then return new; end if;
  cap := private.kind_cap(new.namespace_id, new.type);
  if cap is null then return new; end if;
  perform pg_advisory_xact_lock(hashtext('memr.kind_cap'), hashtext(new.namespace_id::text || '/' || new.type));
  select count(*) into used from public.entry
    where namespace_id = new.namespace_id and kind = 'note' and type = new.type and not deleted and id <> new.id;
  if used >= cap then
    raise exception 'the % plan allows % "%" % in this namespace; upgrade the plan for more',
      coalesce(private.namespace_plan(new.namespace_id), 'current'), cap, new.type, case when cap = 1 then 'page' else 'pages' end;
  end if;
  return new;
end $$;


--
-- Name: tg_entry_lane(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_entry_lane() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if new.kind <> 'event' or new.deleted then return new; end if;
  -- Moved to another namespace (move_entries_to_namespace): bring a custom lane along, so the event keeps its lane.
  if tg_op = 'UPDATE' and old.kind = 'event' and old.namespace_id <> new.namespace_id then
    insert into public.lane (namespace_id, key, label, color, position, hidden, builtin)
    select new.namespace_id, l.key, l.label, l.color, l.position, l.hidden, false
    from public.lane l where l.namespace_id = old.namespace_id and l.key = new.lane and not l.builtin
    on conflict do nothing;
  elsif tg_op = 'UPDATE' and old.kind = 'event' and old.lane is not distinct from new.lane and not old.deleted then
    return new;
  end if;
  if new.lane is null or not exists (select 1 from public.lane where namespace_id = new.namespace_id and key = new.lane) then
    raise exception 'unknown lane "%": add it to this namespace first (lanes here: %)', new.lane,
      (select string_agg(key, ', ' order by position, key) from public.lane where namespace_id = new.namespace_id);
  end if;
  return new;
end $$;


--
-- Name: tg_entry_mentions(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_entry_mentions() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  ids text[] := array[new.id];
begin
  if coalesce(current_setting('memr.purging', true), '') = 'on' then return new; end if;
  if tg_op = 'UPDATE' and new.summary = old.summary and new.body = old.body and new.title = old.title
     and new.deleted = old.deleted and new.type = old.type then
    return new;
  end if;
  -- Entries whose text names this one (by its title, its old title or its id) may now resolve or stop resolving.
  ids := ids || coalesce(array(
    select e.id from public.entry e
    where e.namespace_id = new.namespace_id and e.id <> new.id and not e.deleted
      and (position(lower('[[' || new.title) in lower(e.summary || e.body)) > 0
        or position(lower('[[' || new.id) in lower(e.summary || e.body)) > 0
        or (tg_op = 'UPDATE' and position(lower('[[' || old.title) in lower(e.summary || e.body)) > 0))), '{}');
  perform private.sync_mentions(new.namespace_id, ids);
  return new;
end $$;


--
-- Name: tg_entry_parent(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_entry_parent() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare pk text; cyc boolean; depth int; maxd int := coalesce(private.int_setting('hierarchy.max_depth'), 8);
begin
  if new.parent_id is null then return new; end if;
  if tg_op = 'UPDATE' and old.parent_id is not distinct from new.parent_id and old.kind = new.kind then return new; end if;
  if new.parent_id = new.id then raise exception 'an entry cannot be its own parent'; end if;
  select kind into pk from public.entry where namespace_id = new.namespace_id and id = new.parent_id and not deleted;
  if not found then raise exception 'unknown parent "%"', new.parent_id; end if;
  if pk <> new.kind and not (new.type = 'todo' and pk = 'event') then
    raise exception 'a % can only sit inside another %', case when new.kind = 'event' then 'event' else 'page or to-do' end,
                                                         case when new.kind = 'event' then 'event' else 'page (or, for a to-do, an event)' end;
  end if;
  with recursive up as (
    select id, parent_id, 1 as d from public.entry where namespace_id = new.namespace_id and id = new.parent_id
    union all
    select e.id, e.parent_id, up.d + 1 from public.entry e join up on e.namespace_id = new.namespace_id and e.id = up.parent_id where up.d < 100)
  select coalesce(bool_or(id = new.id), false), coalesce(max(d), 0) into cyc, depth from up;
  if cyc then raise exception 'that would put an entry inside itself'; end if;
  if depth + 1 > maxd then raise exception 'pages can nest at most % levels deep', maxd; end if;
  return new;
end $$;


--
-- Name: tg_entry_picture(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_entry_picture() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $_$
declare
  p jsonb := new.data -> 'picture';
  folder text := new.namespace_id::text || '/' || new.id || '/';
  max_bytes bigint := coalesce((private.setting('picture.max_bytes') #>> '{}')::bigint, 5242880);
begin
  if p is null then return new; end if;
  if tg_op = 'UPDATE' and p is not distinct from old.data -> 'picture' then return new; end if;
  if jsonb_typeof(p) <> 'object' then raise exception 'data.picture must be an object'; end if;
  if (select count(*) from jsonb_object_keys(p) k where k not in ('path', 'mime', 'bytes')) > 0 then
    raise exception 'data.picture takes only path, mime and bytes';
  end if;
  if jsonb_typeof(p -> 'path') is distinct from 'string'
     or not starts_with(p ->> 'path', folder)
     or substr(p ->> 'path', length(folder) + 1) !~ '^[^/]+$' then
    raise exception 'data.picture.path must be <namespace id>/<entry id>/<file>';
  end if;
  if (p ->> 'mime') is null or (p ->> 'mime') not in ('image/jpeg', 'image/png', 'image/webp', 'image/gif') then
    raise exception 'a picture must be a JPEG, PNG, WebP or GIF';
  end if;
  if jsonb_typeof(p -> 'bytes') is distinct from 'number' or (p ->> 'bytes')::numeric <> trunc((p ->> 'bytes')::numeric)
     or (p ->> 'bytes')::numeric < 1 or (p ->> 'bytes')::numeric > max_bytes then
    raise exception 'a picture must be between 1 and % bytes', max_bytes;
  end if;
  return new;
end $_$;


--
-- Name: tg_entry_private(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_entry_private() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare pp uuid; uid uuid := auth.uid(); old_pt uuid; old_cb uuid;
begin
  if coalesce(current_setting('memr.purging', true), '') = 'on' and private.is_trusted() then return new; end if;
  if tg_op = 'UPDATE' then old_pt := old.private_to; old_cb := old.created_by; end if;
  if new.parent_id is not null then
    select private_to into pp from public.entry where namespace_id = new.namespace_id and id = new.parent_id;
    -- Inside a private page: private to the same person.
    if pp is not null then new.private_to := pp; end if;
  end if;
  if old_pt is not distinct from new.private_to then return new; end if;
  if private.is_trusted() then return new; end if;
  if new.private_to is not null then
    -- Making an entry private: only to yourself, and only an entry you wrote (a new entry is yours).
    if new.private_to is distinct from uid and pp is null then raise exception 'an entry can only be made private to you'; end if;
    if tg_op = 'UPDATE' then
      if old_cb is not null and old_cb is distinct from uid then raise exception 'only the author can make an entry private'; end if;
      if exists (select 1 from public.entry c where c.namespace_id = new.namespace_id and c.parent_id = new.id
                  and not c.deleted and c.private_to is null and c.created_by is distinct from uid) then
        raise exception 'it has entries by other people inside it, so it cannot be made private';
      end if;
    end if;
  else
    if old_pt is distinct from uid then raise exception 'only the person it is private to can share it'; end if;
    if new.parent_id is not null and pp is not null then raise exception 'it is inside a private page; share the page first'; end if;
  end if;
  return new;
end $$;


--
-- Name: tg_entry_private_children(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_entry_private_children() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if new.private_to is not null and old.private_to is null then
    update public.entry set private_to = new.private_to
     where namespace_id = new.namespace_id and parent_id = new.id and private_to is distinct from new.private_to;
  end if;
  return new;
end $$;


--
-- Name: tg_entry_unembed(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_entry_unembed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not private.embeddable(new) then
    delete from public.embedding where namespace_id = new.namespace_id and entry_id = new.id;
  end if;
  return new;
end $$;


--
-- Name: tg_lane_guard(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_lane_guard() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if tg_op = 'UPDATE' then
    if new.namespace_id <> old.namespace_id or new.key <> old.key or new.builtin <> old.builtin then
      raise exception 'a lane''s key cannot be changed: add a new lane and move the events';
    end if;
    return new;
  end if;
  -- DELETE: not the built-ins, and not while events use it. (A deleted namespace cascades here too: let that through.)
  if not exists (select 1 from public.namespaces where id = old.namespace_id) then return old; end if;
  if old.builtin then raise exception 'the built-in lane "%" cannot be deleted: hide it instead', old.key; end if;
  if exists (select 1 from public.entry where namespace_id = old.namespace_id and kind = 'event' and lane = old.key and not deleted) then
    raise exception 'lane "%" still has events: move them to another lane first, or hide the lane', old.key;
  end if;
  return old;
end $$;


--
-- Name: tg_link_before(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_link_before() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if tg_op = 'INSERT' and not private.is_trusted() and not private.can_write(new.namespace_id) then
    raise exception 'new row violates row-level security policy for table "link"' using errcode = '42501';
  end if;
  new.to_namespace_id := coalesce(new.to_namespace_id, new.namespace_id);
  if not private.link_pair_ok(new.namespace_id, new.to_namespace_id) then
    raise exception 'a link can only join entries in the same namespace (or a private entry and its own shared namespace)';
  end if;
  if tg_op = 'INSERT' then
    new.created_by := case when private.is_trusted() then coalesce(new.created_by, auth.uid()) else auth.uid() end;
    if new.role <> 'mention' then perform private.count_write(new.namespace_id); end if;
  end if;
  return new;
end $$;


--
-- Name: tg_link_history(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_link_history() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare r public.link := case when tg_op = 'DELETE' then old else new end;
begin
  if coalesce(current_setting('memr.purging', true), '') = 'on' and private.is_trusted() then return r; end if;
  if r.role = 'mention' then return r; end if;
  if not exists (select 1 from public.namespaces where id = r.namespace_id) then return r; end if;
  insert into public.history (namespace_id, actor, action, tbl, row_id, batch_id, reason, before, after)
  values (r.namespace_id, private.history_actor(), case when tg_op = 'INSERT' then 'create' else 'delete' end, 'link',
          r.from_id, private.history_batch(), private.history_reason(),
          case when tg_op = 'DELETE' then to_jsonb(old) end, case when tg_op = 'INSERT' then to_jsonb(new) end);
  return r;
end $$;


--
-- Name: tg_log_setting(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_log_setting() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare j jsonb; ov jsonb; nv jsonb; rk text;
begin
  if tg_op = 'DELETE' then j := to_jsonb(old); ov := j; nv := null;
  else j := to_jsonb(new); nv := j; ov := case when tg_op = 'UPDATE' then to_jsonb(old) end; end if;
  rk := case tg_table_name
          when 'settings' then j ->> 'key'
          when 'plan_settings' then (j ->> 'plan') || '.' || (j ->> 'key')
          else (j ->> 'namespace_id') || '.' || (j ->> 'key') end;
  insert into private.settings_history (actor, tbl, row_key, action, old_value, new_value)
  values (auth.uid(), tg_table_name, rk, lower(tg_op), ov -> 'value', nv -> 'value');
  return coalesce(new, old);
end $$;


--
-- Name: tg_members_before_insert(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_members_before_insert() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare gr public.namespaces; cap int;
begin
  perform pg_advisory_xact_lock(hashtextextended(new.namespace_id::text, 0));
  select * into gr from public.namespaces where id = new.namespace_id;
  if not found then raise exception 'namespace not found'; end if;
  cap := (private.namespace_setting(new.namespace_id, 'seat_cap') #>> '{}')::int;
  if cap is not null and private.seats_used(new.namespace_id) >= cap then
    raise exception 'seat cap reached (% seats)', cap;
  end if;
  return new;
end $$;


--
-- Name: tg_namespace_lanes(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_namespace_lanes() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin perform private.seed_lanes(new.id); return new; end $$;


--
-- Name: tg_namespace_owner_plan(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_namespace_owner_plan() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  new.plan := private.user_plan(new.owner_user_id);
  return new;
end $$;


--
-- Name: tg_namespace_plan_embed(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_namespace_plan_embed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform private.embedding_enqueue_missing(new.id);
  return new;
end $$;


--
-- Name: tg_namespace_plan_unembed(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_namespace_plan_unembed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  delete from public.embedding em
  using public.entry e
  where em.namespace_id = e.namespace_id and em.entry_id = e.id
    and (e.namespace_id = new.id or e.namespace_id in (select id from public.namespaces where scope_namespace_id = new.id))
    and not private.embeddable(e);
  return new;
end $$;


--
-- Name: tg_namespaces_before_delete(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_namespaces_before_delete() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if old.kind = 'private' and old.scope_namespace_id is null
     and exists (select 1 from auth.users where id = old.owner_user_id) then
    raise exception 'a private namespace cannot be deleted while the account exists';
  end if;
  return old;
end $$;


--
-- Name: tg_namespaces_before_update(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_namespaces_before_update() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if new.kind <> old.kind then raise exception 'a namespace cannot change kind'; end if;
  if old.owner_user_id is not null and new.owner_user_id is distinct from old.owner_user_id then raise exception 'a namespace cannot change owner'; end if;
  if new.state is distinct from old.state then new.state_since := now(); end if;
  return new;
end $$;


--
-- Name: tg_touch(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_touch() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin new.updated_at := now(); new.updated_by := auth.uid(); return new; end $$;


--
-- Name: tg_user_plan_lapse(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_user_plan_lapse() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if tg_op = 'INSERT' then
    new.lapsed_at := null;
  elsif new.plan = 'none' and old.plan <> 'none' then
    new.lapsed_at := now(); new.purged_at := null;
  elsif new.plan <> 'none' then
    new.lapsed_at := null; new.purged_at := null;
  end if;
  return new;
end $$;


--
-- Name: tg_user_plan_mirror(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_user_plan_mirror() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update public.namespaces set plan = new.plan where owner_user_id = new.user_id and plan is distinct from new.plan;
  return new;
end $$;


--
-- Name: user_plan(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.user_plan(u uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$ select coalesce((select plan from private.user_plans where user_id = u), 'none') $$;


--
-- Name: wanted_mentions(uuid, text[]); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.wanted_mentions(p_namespace uuid, p_ids text[]) RETURNS TABLE(from_id text, to_id text)
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select distinct s.id, private.resolve_wikilink(p_namespace, t)
  from public.entry s, lateral private.wikilink_targets(s.summary || E'\n' || s.body) t
  where s.namespace_id = p_namespace and s.id = any(p_ids) and not s.deleted
    and private.resolve_wikilink(p_namespace, t) is not null and private.resolve_wikilink(p_namespace, t) <> s.id
$$;


--
-- Name: wikilink_targets(text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.wikilink_targets(p_text text) RETURNS SETOF text
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  select distinct on (lower(btrim(m[1]))) btrim(m[1])
  from regexp_matches(coalesce(p_text, ''), '\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|([^\]\n]+))?\]\]', 'g') m
  where btrim(m[1]) <> ''
$$;


--
-- Name: backlinks(uuid, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.backlinks(p_namespace uuid, p_id text, p_limit integer DEFAULT 50) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'kind', x.kind, 'title', x.title) order by x.updated_at desc, x.id), '[]'::jsonb)
  from (select e.id, case when e.kind = 'event' then 'event' else e.type end as kind, e.title, e.updated_at
        from public.link l join public.entry e on e.namespace_id = l.namespace_id and e.id = l.from_id
        where l.to_namespace_id = p_namespace and l.to_id = p_id and l.role = 'mention' and not e.deleted
        order by e.updated_at desc, e.id limit greatest(p_limit, 1)) x
$$;


--
-- Name: embedding_claim(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.embedding_claim(p_limit integer DEFAULT NULL::integer) RETURNS TABLE(msg_id bigint, namespace_id uuid, entry_id text, model text, text_hash text, content text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  lim int := coalesce(p_limit, private.int_setting('embedding.batch_size'), 10);
  vt  int := coalesce(private.int_setting('embedding.claim_seconds'), 120);
  max_try int := coalesce(private.int_setting('embedding.max_attempts'), 5);
  m record; e public.entry; t text; h text;
begin
  for m in select * from pgmq.read('embedding_jobs', vt, lim) loop
    if m.read_ct > max_try then
      perform pgmq.archive('embedding_jobs', m.msg_id);
      continue;
    end if;
    select * into e from public.entry en
     where en.namespace_id = (m.message ->> 'g')::uuid and en.id = m.message ->> 'e';
    if not found or not private.embeddable(e) then
      perform pgmq.delete('embedding_jobs', m.msg_id);
      continue;
    end if;
    t := private.embed_text(e);
    h := md5(t);
    if exists (select 1 from public.embedding em
               where em.namespace_id = e.namespace_id and em.entry_id = e.id and em.model = private.embed_model() and em.text_hash = h) then
      perform pgmq.delete('embedding_jobs', m.msg_id);
      continue;
    end if;
    msg_id := m.msg_id; namespace_id := e.namespace_id; entry_id := e.id; model := private.embed_model(); text_hash := h; content := t;
    return next;
  end loop;
end $$;


--
-- Name: embedding_status(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.embedding_status() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select jsonb_build_object(
    'queued', (select queue_length from pgmq.metrics('embedding_jobs')),
    'embedded', (select count(*) from public.embedding where model = private.embed_model()),
    'embeddable', (select count(*) from public.entry e where private.embeddable(e)))
$$;


--
-- Name: embedding_store(bigint, uuid, text, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.embedding_store(p_msg_id bigint, p_namespace uuid, p_entry text, p_model text, p_hash text, p_vec text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  insert into public.embedding (namespace_id, entry_id, model, dim, text_hash, vec)
  values (p_namespace, p_entry, p_model, 384, p_hash, p_vec::extensions.vector(384))
  on conflict (namespace_id, entry_id, model)
  do update set text_hash = excluded.text_hash, vec = excluded.vec, dim = excluded.dim;
  perform pgmq.delete('embedding_jobs', p_msg_id);
end $$;


--
-- Name: export_entries(uuid, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.export_entries(p_namespace uuid, p_after text DEFAULT NULL::text, p_limit integer DEFAULT 500) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare rows jsonb; n int;
begin
  if not public.namespace_export_allowed(p_namespace) then raise exception 'export is not available for this namespace'; end if;
  p_limit := least(greatest(coalesce(p_limit, 500), 1), 2000);
  with page as (
    select * from public.entry where namespace_id = p_namespace and not deleted and (p_after is null or id > p_after)
      and (private_to is null or private_to = auth.uid())
    order by id limit p_limit)
  select coalesce(jsonb_agg(to_jsonb(page) - 'fts' order by id), '[]'::jsonb), count(*)::int into rows, n from page;
  return jsonb_build_object('rows', rows, 'next', case when n = p_limit then rows -> (n - 1) ->> 'id' end);
end $$;


--
-- Name: export_history(uuid, bigint, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.export_history(p_namespace uuid, p_after bigint DEFAULT NULL::bigint, p_limit integer DEFAULT 1000) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare rows jsonb; n int;
begin
  if not public.namespace_export_allowed(p_namespace) then raise exception 'export is not available for this namespace'; end if;
  p_limit := least(greatest(coalesce(p_limit, 1000), 1), 5000);
  with page as (
    select * from public.history where namespace_id = p_namespace and (p_after is null or id > p_after)
      and (private_to is null or private_to = auth.uid())
      and (tbl not in ('event', 'entity') or private.entry_visible(p_namespace, row_id))
      and (tbl <> 'link' or (private.entry_visible(p_namespace, row_id) and private.entry_visible(p_namespace, coalesce(after ->> 'to_id', before ->> 'to_id'))))
    order by id limit p_limit)
  select coalesce(jsonb_agg(to_jsonb(page) order by id), '[]'::jsonb), count(*)::int into rows, n from page;
  return jsonb_build_object('rows', rows, 'next', case when n = p_limit then (rows -> (n - 1) ->> 'id')::bigint end);
end $$;


--
-- Name: export_links(uuid, jsonb, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.export_links(p_namespace uuid, p_after jsonb DEFAULT NULL::jsonb, p_limit integer DEFAULT 1000) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare rows jsonb; n int;
begin
  if not public.namespace_export_allowed(p_namespace) then raise exception 'export is not available for this namespace'; end if;
  p_limit := least(greatest(coalesce(p_limit, 1000), 1), 5000);
  with page as (
    select l.* from public.link l
    where l.namespace_id = p_namespace
      and private.entry_visible(l.namespace_id, l.from_id) and private.entry_visible(l.to_namespace_id, l.to_id)
      and (p_after is null or (l.from_id, l.to_namespace_id::text, l.to_id, l.role) >
           (p_after ->> 'from_id', p_after ->> 'to_namespace_id', p_after ->> 'to_id', p_after ->> 'role'))
    order by l.from_id, l.to_namespace_id::text, l.to_id, l.role limit p_limit)
  select coalesce(jsonb_agg(to_jsonb(page) order by from_id, to_namespace_id::text, to_id, role), '[]'::jsonb), count(*)::int into rows, n from page;
  return jsonb_build_object('rows', rows, 'next', case when n = p_limit then rows -> (n - 1) end);
end $$;


--
-- Name: list_notes(uuid, text, text[], text, text, boolean, boolean, integer, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.list_notes(p_namespace uuid, p_kind text, p_status text[] DEFAULT NULL::text[], p_tag text DEFAULT NULL::text, p_assignee text DEFAULT NULL::text, p_ready boolean DEFAULT false, p_blocked boolean DEFAULT false, p_limit integer DEFAULT 25, p_parent text DEFAULT NULL::text) RETURNS TABLE(id text, kind text, name text, snippet text, status text, due text, assignee text, tags jsonb, importance smallint, blocked_by jsonb, updated timestamp with time zone, parent jsonb)
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  with base as (
    select e.*, b.open_blockers, p.parent as parent_json,
           coalesce(e.data ->> 'status', 'open') as raw_status,
           -- The event's dates, when the parent is an event: its start/end text and the last day it can mean.
           p.is_event, p.ev_due, p.ev_last
    from public.entry e
    cross join lateral (
      select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.title) order by t.title), '[]'::jsonb) as open_blockers
      from public.link l join public.entry t on t.namespace_id = l.to_namespace_id and t.id = l.to_id
      where l.namespace_id = e.namespace_id and l.from_id = e.id and l.role = 'blocked_by'
        and not t.deleted and coalesce(t.data ->> 'status', 'open') = 'open') b
    left join lateral (
      select jsonb_build_object('id', t.id, 'name', t.title, 'kind', case when t.kind = 'event' then 'event' else t.type end)
               || case when t.kind = 'event' then jsonb_build_object('start', t.start_date, 'end', t.end_date) else '{}'::jsonb end as parent,
             t.kind = 'event' as is_event,
             case when t.kind = 'event' then coalesce(t.end_date, t.start_date) end as ev_due,
             case when t.kind = 'event' and not t.ongoing then coalesce(t.sort_end, t.sort_start) end as ev_last
      from public.entry t where t.namespace_id = e.namespace_id and t.id = e.parent_id and not t.deleted) p on true
    where e.namespace_id = p_namespace and e.kind = 'note' and e.type = p_kind and not e.deleted
      and (p_tag is null or e.data -> 'tags' @> to_jsonb(p_tag))
      and (p_assignee is null or lower(e.data ->> 'assignee') = lower(p_assignee))
      and (p_parent is null or e.parent_id = p_parent)
  ), shown as (
    select base.*,
           case when raw_status = 'open' and is_event and ev_last is not null and ev_last < current_date then 'expired' else raw_status end as st
    from base
  )
  select s.id, s.type, s.title, left(s.body, 160), s.st,
         coalesce(s.data ->> 'due', case when s.is_event then s.ev_due end), s.data ->> 'assignee', s.data -> 'tags',
         s.importance, s.open_blockers, s.updated_at, s.parent_json
  from shown s
  where (p_status is null or s.st = any(p_status))
    and (not coalesce(p_ready, false) or (s.st = 'open' and s.open_blockers = '[]'::jsonb))
    and (not coalesce(p_blocked, false) or (s.st = 'open' and s.open_blockers <> '[]'::jsonb))
  order by s.st not in ('open', 'expired'), s.st = 'open',
           coalesce(s.data ->> 'due', case when s.is_event then s.ev_due end) nulls last, s.updated_at desc, s.id
  limit least(greatest(coalesce(p_limit, 25), 1), 100)
$$;


--
-- Name: namespace_limits(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.namespace_limits(p_namespace uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare cap int; used int; caps jsonb; counts jsonb;
begin
  if not private.can_see(p_namespace) then return null; end if;
  cap := (private.namespace_setting(p_namespace, 'write_cap_month') #>> '{}')::int;
  select coalesce(sum(writes), 0)::int into used from private.write_counters
    where namespace_id = p_namespace and month = date_trunc('month', now())::date;
  caps := coalesce(private.namespace_setting(p_namespace, 'kind_caps'), '{}'::jsonb);
  select coalesce(jsonb_object_agg(k, (select count(*) from public.entry
                                       where namespace_id = p_namespace and kind = 'note' and type = k and not deleted)), '{}'::jsonb)
    into counts from jsonb_object_keys(caps) k;
  return jsonb_build_object(
    'namespace_id', p_namespace,
    'plan', private.namespace_plan(p_namespace),
    'state', private.namespace_state(p_namespace),
    'seat_cap', private.namespace_setting(p_namespace, 'seat_cap'),
    'seats_used', private.seats_used(p_namespace),
    'write_cap_month', private.namespace_setting(p_namespace, 'write_cap_month'),
    'writes_this_month', used,
    'writes_left', case when cap is null then null else greatest(cap - used, 0) end,
    'writes_reset', (date_trunc('month', now()) + interval '1 month')::date,
    'allowed_kinds', private.namespace_setting(p_namespace, 'allowed_kinds'),
    'kind_caps', caps,
    'kind_counts', counts,
    'embeddings', coalesce(private.namespace_setting(p_namespace, 'embeddings'), 'true'::jsonb),
    'rate_limit_per_minute', private.namespace_setting(p_namespace, 'rate_limit_per_minute'));
end $$;


--
-- Name: recent_changes(uuid[], integer, text, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.recent_changes(p_namespaces uuid[], p_limit integer DEFAULT 20, p_actor text DEFAULT NULL::text, p_since timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  with batches as (
    select h.namespace_id, h.batch_id, min(h.id) as change, min(h.at) as at, min(h.actor) as actor, min(h.reason) as reason,
           bool_and(h.reverted_by is not null) as reverted
    from public.history h
    where h.namespace_id = any(p_namespaces) and h.tbl in ('event', 'entity')
      and (p_actor is null or h.actor = p_actor) and (p_since is null or h.at >= p_since)
    group by h.namespace_id, h.batch_id
    order by min(h.id) desc
    limit least(greatest(coalesce(p_limit, 20), 1), 100))
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
           'change', b.change, 'at', b.at, 'actor', b.actor, 'reason', b.reason,
           'reverted', case when b.reverted then true end,
           'entries', (select jsonb_agg(jsonb_build_object('id', h.row_id, 'action', h.action,
                                                           'title', coalesce(h.after, h.before) ->> 'title') order by h.id)
                       from public.history h
                       where h.namespace_id = b.namespace_id and h.batch_id = b.batch_id and h.tbl in ('event', 'entity'))))
         order by b.change desc), '[]'::jsonb)
  from batches b
$$;


--
-- Name: revert_change(uuid, bigint, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.revert_change(p_namespace uuid, p_change bigint, p_force boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_batch text;
  mark bigint;
  r record;
  b public.entry;
  v_reverted jsonb := '[]'::jsonb;
  v_first bigint;
begin
  if not private.can_write(p_namespace) then raise exception 'you cannot change this namespace'; end if;
  select batch_id into v_batch from public.history where id = p_change and namespace_id = p_namespace and tbl in ('event', 'entity', 'link');
  if v_batch is null or exists (select 1 from public.history h where h.namespace_id = p_namespace and h.batch_id = v_batch
                                   and ((h.tbl in ('event', 'entity') and not private.entry_visible(p_namespace, h.row_id))
                                        or h.private_to is distinct from null and h.private_to is distinct from auth.uid())) then
    raise exception 'no change % in this namespace', p_change;
  end if;
  if v_batch like 'legacy-%' or v_batch like 'import-%' then
    raise exception 'change % is from an import and cannot be reverted as one step', p_change;
  end if;
  -- The change number is the first entry row of the batch, as recent_changes reports it.
  if p_change <> (select min(id) from public.history where namespace_id = p_namespace and batch_id = v_batch and tbl in ('event', 'entity')) then
    raise exception 'use the change number from recent_changes';
  end if;
  if exists (select 1 from public.history where namespace_id = p_namespace and batch_id = v_batch and tbl in ('event', 'entity') and reverted_by is not null) then
    raise exception 'change % was already reverted', p_change;
  end if;
  if not p_force then
    for r in select h.row_id from public.history h
             where h.namespace_id = p_namespace and h.batch_id = v_batch and h.tbl in ('event', 'entity') loop
      if exists (select 1 from public.history later
                 where later.namespace_id = p_namespace and later.row_id = r.row_id and later.tbl in ('event', 'entity')
                   and later.batch_id <> v_batch
                   and later.id > (select max(id) from public.history where namespace_id = p_namespace and batch_id = v_batch)) then
        raise exception '% was changed again after change %; revert the later change first, or force', r.row_id, p_change;
      end if;
    end loop;
  end if;

  perform set_config('memr.reason', 'reverts change ' || p_change, true);
  perform set_config('memr.batch', 'revert-' || p_change || '-' || txid_current(), true);
  select coalesce(max(id), 0) into mark from public.history where namespace_id = p_namespace;

  for r in select id, action, tbl, row_id, before, after from public.history
           where namespace_id = p_namespace and batch_id = v_batch and tbl in ('event', 'entity', 'link') order by id desc loop
    if r.tbl = 'link' then
      if r.action = 'create' then
        delete from public.link where namespace_id = p_namespace and from_id = r.row_id and to_id = r.after ->> 'to_id' and role = r.after ->> 'role';
      else
        insert into public.link (namespace_id, from_id, to_namespace_id, to_id, role)
        select p_namespace, r.before ->> 'from_id', coalesce((r.before ->> 'to_namespace_id')::uuid, p_namespace), r.before ->> 'to_id', r.before ->> 'role'
        where exists (select 1 from public.entry t where t.namespace_id = coalesce((r.before ->> 'to_namespace_id')::uuid, p_namespace)
                        and t.id = r.before ->> 'to_id' and not t.deleted)
        on conflict do nothing;
      end if;
    elsif r.action = 'create' then
      update public.entry set deleted = true where namespace_id = p_namespace and id = r.row_id;
      v_reverted := v_reverted || jsonb_build_object('id', r.row_id, 'action', 'create');
    elsif r.action = 'move' then
      raise exception '% was moved between namespaces; revert is not available for a move', r.row_id;
    else
      b := jsonb_populate_record(null::public.entry, r.before);
      update public.entry set
        type = b.type, title = b.title, summary = b.summary, body = b.body, data = b.data, lane = b.lane,
        importance = b.importance, start_date = b.start_date, start_prec = b.start_prec, end_date = b.end_date,
        end_prec = b.end_prec, ongoing = b.ongoing, sort_start = b.sort_start, sort_end = b.sort_end,
        date_status = b.date_status, parent_id = b.parent_id, confidence = b.confidence, source = b.source,
        visibility = b.visibility, sensitive = b.sensitive, deleted = b.deleted, private_to = b.private_to
      where namespace_id = p_namespace and id = r.row_id;
      v_reverted := v_reverted || jsonb_build_object('id', r.row_id, 'action', r.action);
    end if;
  end loop;

  select min(id) into v_first from public.history where namespace_id = p_namespace and id > mark and tbl in ('event', 'entity');
  if v_first is not null then
    update public.history set reverted_by = v_first
    where namespace_id = p_namespace and batch_id = v_batch and tbl in ('event', 'entity', 'link');
  end if;
  return jsonb_build_object('change', v_first, 'reverted', v_reverted);
end $$;


--
-- Name: save_entry(uuid, jsonb, jsonb, text[], text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_entry(p_namespace uuid, p_row jsonb, p_links jsonb DEFAULT NULL::jsonb, p_link_roles text[] DEFAULT NULL::text[], p_reason text DEFAULT NULL::text) RETURNS bigint
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  v_id text := p_row ->> 'id';
  r public.entry;
  bad text;
  bad_role text;
  first_change bigint;
  mark bigint;
  v_private boolean := case when p_row ? 'private' then (p_row ->> 'private')::boolean end;
begin
  if v_id is null or v_id = '' then raise exception 'id is required'; end if;
  if p_reason is not null then perform set_config('memr.reason', p_reason, true); end if;
  select coalesce(max(id), 0) into mark from public.history where namespace_id = p_namespace;

  r := jsonb_populate_record(null::public.entry, p_row);
  if r.kind is null or r.type is null or r.title is null then raise exception 'kind, type and title are required'; end if;
  -- A parent is a live entry of the same sort in this namespace (an event inside an event, a page or to-do inside a page);
  -- the entry trigger also refuses cycles and too deep a tree.
  if r.parent_id is not null and not exists (
       select 1 from public.entry where namespace_id = p_namespace and id = r.parent_id and not deleted
         and (kind = r.kind or (r.type = 'todo' and kind = 'event'))) then
    raise exception 'unknown parent % "%"', case when r.kind = 'event' then 'event' else 'page' end, r.parent_id;
  end if;

  -- Insert or update, never an upsert: ON CONFLICT runs the insert trigger too, which would count a second write.
  if exists (select 1 from public.entry where namespace_id = p_namespace and id = v_id) then
    update public.entry set
      type = r.type, title = r.title, summary = coalesce(r.summary, ''), body = coalesce(r.body, ''), data = coalesce(r.data, '{}'),
      lane = r.lane, importance = coalesce(r.importance, 6), start_date = r.start_date, start_prec = r.start_prec,
      end_date = r.end_date, end_prec = r.end_prec, ongoing = coalesce(r.ongoing, false), sort_start = r.sort_start,
      sort_end = r.sort_end, date_status = coalesce(r.date_status, 'needs_date'), parent_id = r.parent_id,
      confidence = coalesce(r.confidence, 'confirmed'), source = coalesce(r.source, ''), visibility = coalesce(r.visibility, 'private'),
      sensitive = coalesce(r.sensitive, false), deleted = coalesce(r.deleted, false),
      private_to = case when v_private is true then auth.uid() when v_private is false then null else private_to end
    where namespace_id = p_namespace and id = v_id and kind = r.kind;
    if not found then raise exception 'entry "%" already exists as another kind, or you cannot edit it', v_id; end if;
  else
    insert into public.entry (namespace_id, id, kind, type, title, summary, body, data, lane, importance,
                              start_date, start_prec, end_date, end_prec, ongoing, sort_start, sort_end, date_status,
                              parent_id, confidence, source, visibility, sensitive, deleted, private_to)
    values (p_namespace, v_id, r.kind, r.type, r.title, coalesce(r.summary, ''), coalesce(r.body, ''), coalesce(r.data, '{}'),
            r.lane, coalesce(r.importance, 6), r.start_date, r.start_prec, r.end_date, r.end_prec, coalesce(r.ongoing, false),
            r.sort_start, r.sort_end, coalesce(r.date_status, 'needs_date'), r.parent_id, coalesce(r.confidence, 'confirmed'),
            coalesce(r.source, ''), coalesce(r.visibility, 'private'), coalesce(r.sensitive, false), coalesce(r.deleted, false),
            case when v_private is true then auth.uid() end);
  end if;

  if p_link_roles is not null then
    -- Each wanted link must point at a live entry of the right kind in this namespace.
    select l ->> 'to_id', l ->> 'role' into bad, bad_role
    from jsonb_array_elements(coalesce(p_links, '[]')) l
    where (l ->> 'role') = any(p_link_roles) and not exists (
      select 1 from public.entry t
      where t.namespace_id = p_namespace and t.id = l ->> 'to_id' and not t.deleted
        and (case l ->> 'role' when 'blocked_by' then t.type = 'todo' and t.kind = 'note'
                               when 'person' then t.type = 'person' when 'place' then t.type = 'place'
                               when 'org' then t.type = 'org' else true end))
    limit 1;
    if bad is not null then
      if bad_role = 'blocked_by' then raise exception 'blocked_by "%" is not a to-do', bad; end if;
      raise exception 'links to unknown entry "%"', bad;
    end if;
    if exists (select 1 from jsonb_array_elements(coalesce(p_links, '[]')) l where l ->> 'role' = 'blocked_by' and l ->> 'to_id' = v_id) then
      raise exception 'a to-do cannot be blocked by itself';
    end if;
    delete from public.link k
    where k.namespace_id = p_namespace and k.from_id = v_id and k.role = any(p_link_roles)
      and not exists (select 1 from jsonb_array_elements(coalesce(p_links, '[]')) l
                      where l ->> 'to_id' = k.to_id and l ->> 'role' = k.role and k.to_namespace_id = p_namespace);
    insert into public.link (namespace_id, from_id, to_namespace_id, to_id, role)
    select distinct p_namespace, v_id, p_namespace, l ->> 'to_id', l ->> 'role'
    from jsonb_array_elements(coalesce(p_links, '[]')) l
    where (l ->> 'role') = any(p_link_roles)
      and not exists (select 1 from public.link k where k.namespace_id = p_namespace and k.from_id = v_id
                        and k.to_namespace_id = p_namespace and k.to_id = l ->> 'to_id' and k.role = l ->> 'role');

    if 'blocked_by' = any(p_link_roles) and exists (
      with recursive chain(id) as (
        select to_id from public.link where namespace_id = p_namespace and from_id = v_id and role = 'blocked_by'
        union
        select k.to_id from public.link k join chain c on k.from_id = c.id where k.namespace_id = p_namespace and k.role = 'blocked_by')
      select 1 from chain where id = v_id) then
      raise exception 'that would make to-dos wait on each other in a circle';
    end if;
  end if;

  select min(id) into first_change from public.history
  where namespace_id = p_namespace and id > mark
    and (batch_id = 'tx-' || txid_current()::text or batch_id = current_setting('memr.batch', true));
  return first_change;
end $$;


--
-- Name: search_entries(uuid[], text, text, text, date, date, integer, text, integer, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.search_entries(p_namespaces uuid[], p_query text, p_kind text DEFAULT NULL::text, p_lane text DEFAULT NULL::text, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_min_importance integer DEFAULT NULL::integer, p_linked_to text DEFAULT NULL::text, p_limit integer DEFAULT 25, p_query_vec text DEFAULT NULL::text) RETURNS TABLE(namespace_id uuid, id text, kind text, title text, summary text, lane text, importance smallint, start text, "end" text, ongoing boolean, parent_id text, sensitive boolean, score numeric, match text)
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  with q as (
    select t, websearch_to_tsquery('english', t) as tsq,
           '%' || regexp_replace(t, '([\\%_])', '\\\1', 'g') || '%' as pat,
           case when p_query_vec is null then null else p_query_vec::extensions.vector(384) end as qv,
           coalesce((private.setting('embedding.max_distance') #>> '{}')::float8, 0.17) as maxd,
           private.embed_model() as model
    from (select regexp_replace(coalesce(p_query, ''), '[''’]', '', 'g') as t) s),
  cand as (
    select e.* from public.entry e
    where e.namespace_id = any(p_namespaces) and not e.deleted
      and private.kind_allowed(e.namespace_id, case when e.kind = 'event' then 'event' else e.type end)
      and (p_kind is null or (p_kind = 'event' and e.kind = 'event') or (e.kind = 'note' and e.type = p_kind))
      and (p_lane is null or e.lane = p_lane)
      and (p_min_importance is null or e.importance >= p_min_importance)
      and (p_to is null or e.sort_start <= p_to)
      and (p_from is null or e.ongoing or e.sort_end >= p_from)
      and (p_linked_to is null or exists (
            select 1 from public.link l
            where l.role not in ('mention', 'blocked_by')
              and ((l.namespace_id = e.namespace_id and l.from_id = e.id and l.to_id = p_linked_to)
                or (l.to_namespace_id = e.namespace_id and l.to_id = e.id and l.from_id = p_linked_to))))),
  kw as (
    select c.namespace_id, c.id, row_number() over (order by ts_rank_cd(c.fts, q.tsq) desc, c.importance desc, c.id) as rn
    from cand c, q
    where c.fts @@ q.tsq
       or replace(replace(c.title, '''', ''), '’', '') ilike q.pat
       or replace(replace(c.summary, '''', ''), '’', '') ilike q.pat
       or replace(replace(c.body, '''', ''), '’', '') ilike q.pat
    order by rn limit 30),
  mean as (
    select c.namespace_id, c.id, row_number() over (order by em.vec operator(extensions.<=>) q.qv, c.id) as rn
    from q cross join cand c
    join public.embedding em on em.namespace_id = c.namespace_id and em.entry_id = c.id and em.model = q.model
    where q.qv is not null and em.vec operator(extensions.<=>) q.qv < q.maxd
    order by rn limit 30),
  fused as (
    select coalesce(k.namespace_id, m.namespace_id) as namespace_id, coalesce(k.id, m.id) as id,
           coalesce(1.0 / (60 + k.rn), 0) + coalesce(1.0 / (60 + m.rn), 0) as s,
           case when k.id is not null and m.id is not null then 'both' when k.id is not null then 'keyword' else 'meaning' end as match
    from kw k full join mean m on m.namespace_id = k.namespace_id and m.id = k.id)
  select e.namespace_id, e.id, case when e.kind = 'event' then 'event' else e.type end, e.title, e.summary, e.lane, e.importance,
         e.start_date, e.end_date, e.ongoing, e.parent_id, e.sensitive,
         round((f.s * (1 + 0.02 * (e.importance - 5)))::numeric, 4), f.match
  from fused f join public.entry e on e.namespace_id = f.namespace_id and e.id = f.id
  order by 13 desc, e.id
  limit least(greatest(coalesce(p_limit, 25), 1), 100)
$$;


--
-- Name: unresolved_links(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.unresolved_links(p_namespace uuid, p_id text) RETURNS text[]
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select coalesce(array_agg(t order by t), '{}')
  from public.entry s, lateral private.wikilink_targets(s.summary || E'\n' || s.body) t
  where s.namespace_id = p_namespace and s.id = p_id and private.resolve_wikilink(p_namespace, t) is null
$$;


--
-- Name: namespace_overrides; Type: TABLE; Schema: private; Owner: -
--

CREATE TABLE private.namespace_overrides (
    namespace_id uuid NOT NULL,
    key text NOT NULL,
    value jsonb NOT NULL,
    reason text NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT namespace_overrides_reason_check CHECK ((length(TRIM(BOTH FROM reason)) > 0))
);


--
-- Name: plan_settings; Type: TABLE; Schema: private; Owner: -
--

CREATE TABLE private.plan_settings (
    plan text NOT NULL,
    key text NOT NULL,
    value jsonb NOT NULL,
    description text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid,
    CONSTRAINT plan_settings_plan_check CHECK ((plan = ANY (ARRAY['none'::text, 'personal'::text, 'family'::text, 'team'::text])))
);


--
-- Name: settings; Type: TABLE; Schema: private; Owner: -
--

CREATE TABLE private.settings (
    key text NOT NULL,
    value jsonb NOT NULL,
    description text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid
);


--
-- Name: settings_history; Type: TABLE; Schema: private; Owner: -
--

CREATE TABLE private.settings_history (
    id bigint NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    actor uuid,
    tbl text NOT NULL,
    row_key text NOT NULL,
    action text NOT NULL,
    old_value jsonb,
    new_value jsonb
);


--
-- Name: settings_history_id_seq; Type: SEQUENCE; Schema: private; Owner: -
--

CREATE SEQUENCE private.settings_history_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: settings_history_id_seq; Type: SEQUENCE OWNED BY; Schema: private; Owner: -
--

ALTER SEQUENCE private.settings_history_id_seq OWNED BY private.settings_history.id;


--
-- Name: user_plans; Type: TABLE; Schema: private; Owner: -
--

CREATE TABLE private.user_plans (
    user_id uuid NOT NULL,
    plan text DEFAULT 'none'::text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    lapsed_at timestamp with time zone,
    purged_at timestamp with time zone,
    CONSTRAINT user_plans_plan_check CHECK ((plan = ANY (ARRAY['none'::text, 'personal'::text, 'family'::text, 'team'::text])))
);


--
-- Name: write_counters; Type: TABLE; Schema: private; Owner: -
--

CREATE TABLE private.write_counters (
    namespace_id uuid NOT NULL,
    month date NOT NULL,
    writes integer DEFAULT 0 NOT NULL
);


--
-- Name: embedding; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.embedding (
    namespace_id uuid NOT NULL,
    entry_id text NOT NULL,
    model text NOT NULL,
    dim integer NOT NULL,
    text_hash text NOT NULL,
    vec extensions.vector(384) NOT NULL
);


--
-- Name: history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.history (
    id bigint NOT NULL,
    namespace_id uuid NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    actor text NOT NULL,
    action text NOT NULL,
    tbl text NOT NULL,
    row_id text NOT NULL,
    batch_id text NOT NULL,
    before jsonb,
    after jsonb,
    reason text,
    reverted_by bigint,
    private_to uuid
);


--
-- Name: history_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.history_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: history_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.history_id_seq OWNED BY public.history.id;


--
-- Name: lane; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.lane (
    namespace_id uuid NOT NULL,
    key text NOT NULL,
    label text NOT NULL,
    color text,
    "position" integer DEFAULT 0 NOT NULL,
    hidden boolean DEFAULT false NOT NULL,
    builtin boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT lane_color_check CHECK (((color IS NULL) OR (color ~ '^#[0-9a-fA-F]{6}$'::text))),
    CONSTRAINT lane_key_check CHECK ((key ~ '^[a-z][a-z0-9_-]{0,31}$'::text)),
    CONSTRAINT lane_label_check CHECK (((length(btrim(label)) >= 1) AND (length(btrim(label)) <= 40)))
);


--
-- Name: link; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.link (
    namespace_id uuid NOT NULL,
    from_id text NOT NULL,
    to_namespace_id uuid NOT NULL,
    to_id text NOT NULL,
    role text DEFAULT 'related'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid
);


--
-- Name: namespace_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.namespace_members (
    namespace_id uuid NOT NULL,
    user_id uuid NOT NULL,
    role text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    invited_by uuid,
    CONSTRAINT namespace_members_role_check CHECK ((role = ANY (ARRAY['owner'::text, 'admin'::text, 'member'::text, 'read_only'::text])))
);


--
-- Name: namespaces; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.namespaces (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    kind text NOT NULL,
    scope_namespace_id uuid,
    owner_user_id uuid,
    plan text,
    billing_owner uuid,
    subscription_ref text,
    state text DEFAULT 'active'::text NOT NULL,
    state_since timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    CONSTRAINT namespaces_kind_check CHECK ((kind = ANY (ARRAY['private'::text, 'shared'::text]))),
    CONSTRAINT namespaces_name_check CHECK (((length(TRIM(BOTH FROM name)) >= 1) AND (length(TRIM(BOTH FROM name)) <= 120))),
    CONSTRAINT namespaces_plan_check CHECK ((plan = ANY (ARRAY['none'::text, 'personal'::text, 'family'::text, 'team'::text]))),
    CONSTRAINT namespaces_shape CHECK (((scope_namespace_id IS NULL) AND (owner_user_id IS NOT NULL))),
    CONSTRAINT namespaces_state_check CHECK ((state = ANY (ARRAY['active'::text, 'read_only'::text, 'export_only'::text, 'hidden'::text, 'deleted'::text])))
);


--
-- Name: my_namespaces; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.my_namespaces WITH (security_invoker='true') AS
 SELECT g.id,
    g.name,
    g.kind,
    g.scope_namespace_id,
    m.role,
    private.namespace_plan(g.id) AS plan,
    private.namespace_state(g.id) AS state,
    (g.billing_owner = auth.uid()) AS is_billing_owner
   FROM (public.namespaces g
     JOIN public.namespace_members m ON (((m.namespace_id = g.id) AND (m.user_id = auth.uid()))));


--
-- Name: user_preferences; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_preferences (
    user_id uuid NOT NULL,
    default_namespace uuid,
    timezone text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT user_preferences_timezone_check CHECK (((timezone IS NULL) OR ((length(timezone) >= 1) AND (length(timezone) <= 64))))
);


--
-- Name: settings_history id; Type: DEFAULT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.settings_history ALTER COLUMN id SET DEFAULT nextval('private.settings_history_id_seq'::regclass);


--
-- Name: history id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.history ALTER COLUMN id SET DEFAULT nextval('public.history_id_seq'::regclass);


--
-- Name: namespace_overrides namespace_overrides_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.namespace_overrides
    ADD CONSTRAINT namespace_overrides_pkey PRIMARY KEY (namespace_id, key);


--
-- Name: plan_settings plan_settings_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.plan_settings
    ADD CONSTRAINT plan_settings_pkey PRIMARY KEY (plan, key);


--
-- Name: settings_history settings_history_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.settings_history
    ADD CONSTRAINT settings_history_pkey PRIMARY KEY (id);


--
-- Name: settings settings_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.settings
    ADD CONSTRAINT settings_pkey PRIMARY KEY (key);


--
-- Name: user_plans user_plans_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.user_plans
    ADD CONSTRAINT user_plans_pkey PRIMARY KEY (user_id);


--
-- Name: write_counters write_counters_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.write_counters
    ADD CONSTRAINT write_counters_pkey PRIMARY KEY (namespace_id, month);


--
-- Name: embedding embedding_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.embedding
    ADD CONSTRAINT embedding_pkey PRIMARY KEY (namespace_id, entry_id, model);


--
-- Name: entry entry_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entry
    ADD CONSTRAINT entry_pkey PRIMARY KEY (namespace_id, id);


--
-- Name: history history_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.history
    ADD CONSTRAINT history_pkey PRIMARY KEY (id);


--
-- Name: lane lane_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lane
    ADD CONSTRAINT lane_pkey PRIMARY KEY (namespace_id, key);


--
-- Name: link link_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.link
    ADD CONSTRAINT link_pkey PRIMARY KEY (namespace_id, from_id, to_namespace_id, to_id, role);


--
-- Name: namespace_members namespace_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.namespace_members
    ADD CONSTRAINT namespace_members_pkey PRIMARY KEY (namespace_id, user_id);


--
-- Name: namespaces namespaces_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.namespaces
    ADD CONSTRAINT namespaces_pkey PRIMARY KEY (id);


--
-- Name: namespaces namespaces_subscription_ref_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.namespaces
    ADD CONSTRAINT namespaces_subscription_ref_key UNIQUE (subscription_ref);


--
-- Name: user_preferences user_preferences_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_preferences
    ADD CONSTRAINT user_preferences_pkey PRIMARY KEY (user_id);


--
-- Name: embedding_vec_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX embedding_vec_idx ON public.embedding USING hnsw (vec extensions.vector_cosine_ops);


--
-- Name: entry_fts_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX entry_fts_idx ON public.entry USING gin (fts);


--
-- Name: entry_parent_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX entry_parent_idx ON public.entry USING btree (namespace_id, parent_id) WHERE (parent_id IS NOT NULL);


--
-- Name: entry_picture_path_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX entry_picture_path_idx ON public.entry USING btree ((((data -> 'picture'::text) ->> 'path'::text))) WHERE (data ? 'picture'::text);


--
-- Name: entry_private_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX entry_private_idx ON public.entry USING btree (namespace_id, private_to) WHERE (private_to IS NOT NULL);


--
-- Name: entry_range_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX entry_range_idx ON public.entry USING btree (namespace_id, kind, sort_start, sort_end);


--
-- Name: entry_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX entry_type_idx ON public.entry USING btree (namespace_id, type) WHERE (NOT deleted);


--
-- Name: history_batch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX history_batch_idx ON public.history USING btree (namespace_id, batch_id);


--
-- Name: history_row_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX history_row_idx ON public.history USING btree (namespace_id, row_id, id);


--
-- Name: link_target_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX link_target_idx ON public.link USING btree (to_namespace_id, to_id);


--
-- Name: namespace_members_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX namespace_members_user_idx ON public.namespace_members USING btree (user_id, namespace_id);


--
-- Name: namespaces_one_personal_per_user; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX namespaces_one_personal_per_user ON public.namespaces USING btree (owner_user_id) WHERE ((kind = 'private'::text) AND (scope_namespace_id IS NULL));


--
-- Name: namespaces_scope_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX namespaces_scope_idx ON public.namespaces USING btree (scope_namespace_id) WHERE (scope_namespace_id IS NOT NULL);


--
-- Name: namespaces_state_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX namespaces_state_idx ON public.namespaces USING btree (state) WHERE (state <> 'active'::text);


--
-- Name: namespace_overrides namespace_overrides_log; Type: TRIGGER; Schema: private; Owner: -
--

CREATE TRIGGER namespace_overrides_log AFTER INSERT OR DELETE OR UPDATE ON private.namespace_overrides FOR EACH ROW EXECUTE FUNCTION private.tg_log_setting();


--
-- Name: plan_settings plan_settings_log; Type: TRIGGER; Schema: private; Owner: -
--

CREATE TRIGGER plan_settings_log AFTER INSERT OR DELETE OR UPDATE ON private.plan_settings FOR EACH ROW EXECUTE FUNCTION private.tg_log_setting();


--
-- Name: plan_settings plan_settings_touch; Type: TRIGGER; Schema: private; Owner: -
--

CREATE TRIGGER plan_settings_touch BEFORE UPDATE ON private.plan_settings FOR EACH ROW EXECUTE FUNCTION private.tg_touch();


--
-- Name: settings settings_log; Type: TRIGGER; Schema: private; Owner: -
--

CREATE TRIGGER settings_log AFTER INSERT OR DELETE OR UPDATE ON private.settings FOR EACH ROW EXECUTE FUNCTION private.tg_log_setting();


--
-- Name: settings settings_touch; Type: TRIGGER; Schema: private; Owner: -
--

CREATE TRIGGER settings_touch BEFORE UPDATE ON private.settings FOR EACH ROW EXECUTE FUNCTION private.tg_touch();


--
-- Name: user_plans user_plan_lapse; Type: TRIGGER; Schema: private; Owner: -
--

CREATE TRIGGER user_plan_lapse BEFORE INSERT OR UPDATE OF plan ON private.user_plans FOR EACH ROW EXECUTE FUNCTION private.tg_user_plan_lapse();


--
-- Name: user_plans user_plan_mirror; Type: TRIGGER; Schema: private; Owner: -
--

CREATE TRIGGER user_plan_mirror AFTER INSERT OR UPDATE OF plan ON private.user_plans FOR EACH ROW EXECUTE FUNCTION private.tg_user_plan_mirror();


--
-- Name: embedding embedding_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER embedding_guard BEFORE INSERT OR UPDATE ON public.embedding FOR EACH ROW EXECUTE FUNCTION private.tg_embedding_guard();


--
-- Name: entry entry_before; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER entry_before BEFORE INSERT OR UPDATE ON public.entry FOR EACH ROW EXECUTE FUNCTION private.tg_entry_before();


--
-- Name: entry entry_embed_enqueue; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER entry_embed_enqueue AFTER INSERT OR UPDATE ON public.entry FOR EACH ROW EXECUTE FUNCTION private.tg_entry_embed_enqueue();


--
-- Name: entry entry_history; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER entry_history AFTER INSERT OR UPDATE ON public.entry FOR EACH ROW EXECUTE FUNCTION private.tg_entry_history();


--
-- Name: entry entry_kind_cap; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER entry_kind_cap BEFORE INSERT OR UPDATE ON public.entry FOR EACH ROW EXECUTE FUNCTION private.tg_entry_kind_cap();


--
-- Name: entry entry_lane; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER entry_lane BEFORE INSERT OR UPDATE ON public.entry FOR EACH ROW EXECUTE FUNCTION private.tg_entry_lane();


--
-- Name: entry entry_mentions; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER entry_mentions AFTER INSERT OR UPDATE ON public.entry FOR EACH ROW EXECUTE FUNCTION private.tg_entry_mentions();


--
-- Name: entry entry_parent; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER entry_parent BEFORE INSERT OR UPDATE ON public.entry FOR EACH ROW EXECUTE FUNCTION private.tg_entry_parent();


--
-- Name: entry entry_picture; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER entry_picture BEFORE INSERT OR UPDATE ON public.entry FOR EACH ROW EXECUTE FUNCTION private.tg_entry_picture();


--
-- Name: entry entry_private; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER entry_private BEFORE INSERT OR UPDATE ON public.entry FOR EACH ROW EXECUTE FUNCTION private.tg_entry_private();


--
-- Name: entry entry_private_children; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER entry_private_children AFTER UPDATE OF private_to ON public.entry FOR EACH ROW EXECUTE FUNCTION private.tg_entry_private_children();


--
-- Name: entry entry_unembed; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER entry_unembed AFTER UPDATE ON public.entry FOR EACH ROW EXECUTE FUNCTION private.tg_entry_unembed();


--
-- Name: lane lane_guard; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER lane_guard BEFORE DELETE OR UPDATE ON public.lane FOR EACH ROW EXECUTE FUNCTION private.tg_lane_guard();


--
-- Name: link link_before; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER link_before BEFORE INSERT OR UPDATE ON public.link FOR EACH ROW EXECUTE FUNCTION private.tg_link_before();


--
-- Name: link link_history; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER link_history AFTER INSERT OR DELETE ON public.link FOR EACH ROW EXECUTE FUNCTION private.tg_link_history();


--
-- Name: namespaces namespace_lanes; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER namespace_lanes AFTER INSERT ON public.namespaces FOR EACH ROW EXECUTE FUNCTION private.tg_namespace_lanes();


--
-- Name: namespace_members namespace_members_before_insert; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER namespace_members_before_insert BEFORE INSERT ON public.namespace_members FOR EACH ROW EXECUTE FUNCTION private.tg_members_before_insert();


--
-- Name: namespaces namespace_owner_plan; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER namespace_owner_plan BEFORE INSERT ON public.namespaces FOR EACH ROW EXECUTE FUNCTION private.tg_namespace_owner_plan();


--
-- Name: namespaces namespace_plan_embed; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER namespace_plan_embed AFTER UPDATE OF plan ON public.namespaces FOR EACH ROW WHEN ((new.plan IS DISTINCT FROM old.plan)) EXECUTE FUNCTION private.tg_namespace_plan_embed();


--
-- Name: namespaces namespace_plan_unembed; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER namespace_plan_unembed AFTER UPDATE OF plan ON public.namespaces FOR EACH ROW WHEN ((new.plan IS DISTINCT FROM old.plan)) EXECUTE FUNCTION private.tg_namespace_plan_unembed();


--
-- Name: namespaces namespaces_before_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER namespaces_before_delete BEFORE DELETE ON public.namespaces FOR EACH ROW EXECUTE FUNCTION private.tg_namespaces_before_delete();


--
-- Name: namespaces namespaces_before_update; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER namespaces_before_update BEFORE UPDATE ON public.namespaces FOR EACH ROW EXECUTE FUNCTION private.tg_namespaces_before_update();


--
-- Name: namespace_overrides namespace_overrides_namespace_id_fkey; Type: FK CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.namespace_overrides
    ADD CONSTRAINT namespace_overrides_namespace_id_fkey FOREIGN KEY (namespace_id) REFERENCES public.namespaces(id) ON DELETE CASCADE;


--
-- Name: user_plans user_plans_user_id_fkey; Type: FK CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.user_plans
    ADD CONSTRAINT user_plans_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: write_counters write_counters_namespace_id_fkey; Type: FK CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.write_counters
    ADD CONSTRAINT write_counters_namespace_id_fkey FOREIGN KEY (namespace_id) REFERENCES public.namespaces(id) ON DELETE CASCADE;


--
-- Name: embedding embedding_namespace_id_entry_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.embedding
    ADD CONSTRAINT embedding_namespace_id_entry_id_fkey FOREIGN KEY (namespace_id, entry_id) REFERENCES public.entry(namespace_id, id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: entry entry_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entry
    ADD CONSTRAINT entry_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;


--
-- Name: entry entry_namespace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entry
    ADD CONSTRAINT entry_namespace_id_fkey FOREIGN KEY (namespace_id) REFERENCES public.namespaces(id) ON DELETE CASCADE;


--
-- Name: entry entry_namespace_id_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entry
    ADD CONSTRAINT entry_namespace_id_parent_id_fkey FOREIGN KEY (namespace_id, parent_id) REFERENCES public.entry(namespace_id, id) ON DELETE SET NULL (parent_id);


--
-- Name: entry entry_private_to_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entry
    ADD CONSTRAINT entry_private_to_fkey FOREIGN KEY (private_to) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: entry entry_updated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entry
    ADD CONSTRAINT entry_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL;


--
-- Name: history history_namespace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.history
    ADD CONSTRAINT history_namespace_id_fkey FOREIGN KEY (namespace_id) REFERENCES public.namespaces(id) ON DELETE CASCADE;


--
-- Name: history history_reverted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.history
    ADD CONSTRAINT history_reverted_by_fkey FOREIGN KEY (reverted_by) REFERENCES public.history(id) ON DELETE SET NULL;


--
-- Name: lane lane_namespace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lane
    ADD CONSTRAINT lane_namespace_id_fkey FOREIGN KEY (namespace_id) REFERENCES public.namespaces(id) ON DELETE CASCADE;


--
-- Name: link link_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.link
    ADD CONSTRAINT link_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;


--
-- Name: link link_namespace_id_from_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.link
    ADD CONSTRAINT link_namespace_id_from_id_fkey FOREIGN KEY (namespace_id, from_id) REFERENCES public.entry(namespace_id, id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: link link_to_namespace_id_to_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.link
    ADD CONSTRAINT link_to_namespace_id_to_id_fkey FOREIGN KEY (to_namespace_id, to_id) REFERENCES public.entry(namespace_id, id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- Name: namespace_members namespace_members_invited_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.namespace_members
    ADD CONSTRAINT namespace_members_invited_by_fkey FOREIGN KEY (invited_by) REFERENCES auth.users(id) ON DELETE SET NULL;


--
-- Name: namespace_members namespace_members_namespace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.namespace_members
    ADD CONSTRAINT namespace_members_namespace_id_fkey FOREIGN KEY (namespace_id) REFERENCES public.namespaces(id) ON DELETE CASCADE;


--
-- Name: namespace_members namespace_members_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.namespace_members
    ADD CONSTRAINT namespace_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: namespaces namespaces_billing_owner_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.namespaces
    ADD CONSTRAINT namespaces_billing_owner_fkey FOREIGN KEY (billing_owner) REFERENCES auth.users(id) ON DELETE SET NULL;


--
-- Name: namespaces namespaces_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.namespaces
    ADD CONSTRAINT namespaces_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;


--
-- Name: namespaces namespaces_owner_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.namespaces
    ADD CONSTRAINT namespaces_owner_user_id_fkey FOREIGN KEY (owner_user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: namespaces namespaces_scope_namespace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.namespaces
    ADD CONSTRAINT namespaces_scope_namespace_id_fkey FOREIGN KEY (scope_namespace_id) REFERENCES public.namespaces(id) ON DELETE CASCADE;


--
-- Name: user_preferences user_preferences_default_namespace_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_preferences
    ADD CONSTRAINT user_preferences_default_namespace_fkey FOREIGN KEY (default_namespace) REFERENCES public.namespaces(id) ON DELETE SET NULL;


--
-- Name: user_preferences user_preferences_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_preferences
    ADD CONSTRAINT user_preferences_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: namespace_overrides; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.namespace_overrides ENABLE ROW LEVEL SECURITY;

--
-- Name: plan_settings; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.plan_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: settings; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.settings ENABLE ROW LEVEL SECURITY;

--
-- Name: settings_history; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.settings_history ENABLE ROW LEVEL SECURITY;

--
-- Name: user_plans; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.user_plans ENABLE ROW LEVEL SECURITY;

--
-- Name: write_counters; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.write_counters ENABLE ROW LEVEL SECURITY;

--
-- Name: embedding; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.embedding ENABLE ROW LEVEL SECURITY;

--
-- Name: embedding embedding_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY embedding_select ON public.embedding FOR SELECT TO authenticated USING ((private.can_read(namespace_id) AND private.entry_visible(namespace_id, entry_id)));


--
-- Name: entry; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.entry ENABLE ROW LEVEL SECURITY;

--
-- Name: entry entry_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY entry_insert ON public.entry FOR INSERT TO authenticated WITH CHECK ((private.can_write(namespace_id) AND ((private_to IS NULL) OR (private_to = ( SELECT auth.uid() AS uid)))));


--
-- Name: entry entry_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY entry_select ON public.entry FOR SELECT TO authenticated USING ((private.can_read(namespace_id) AND ((private_to IS NULL) OR (private_to = ( SELECT auth.uid() AS uid)))));


--
-- Name: entry entry_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY entry_update ON public.entry FOR UPDATE TO authenticated USING ((private.can_write(namespace_id) AND ((private_to IS NULL) OR (private_to = ( SELECT auth.uid() AS uid))))) WITH CHECK ((private.can_write(namespace_id) AND ((private_to IS NULL) OR (private_to = ( SELECT auth.uid() AS uid)))));


--
-- Name: history; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.history ENABLE ROW LEVEL SECURITY;

--
-- Name: history history_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY history_select ON public.history FOR SELECT TO authenticated USING ((private.can_read(namespace_id) AND ((private_to IS NULL) OR (private_to = ( SELECT auth.uid() AS uid))) AND ((tbl <> ALL (ARRAY['event'::text, 'entity'::text])) OR private.entry_visible(namespace_id, row_id)) AND ((tbl <> 'link'::text) OR (private.entry_visible(namespace_id, row_id) AND private.entry_visible(namespace_id, COALESCE((after ->> 'to_id'::text), (before ->> 'to_id'::text)))))));


--
-- Name: lane; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.lane ENABLE ROW LEVEL SECURITY;

--
-- Name: lane lane_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY lane_delete ON public.lane FOR DELETE TO authenticated USING (private.can_write(namespace_id));


--
-- Name: lane lane_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY lane_insert ON public.lane FOR INSERT TO authenticated WITH CHECK ((private.can_write(namespace_id) AND (NOT builtin)));


--
-- Name: lane lane_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY lane_select ON public.lane FOR SELECT TO authenticated USING (private.can_read(namespace_id));


--
-- Name: lane lane_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY lane_update ON public.lane FOR UPDATE TO authenticated USING (private.can_write(namespace_id)) WITH CHECK (private.can_write(namespace_id));


--
-- Name: link; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.link ENABLE ROW LEVEL SECURITY;

--
-- Name: link link_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY link_delete ON public.link FOR DELETE TO authenticated USING ((private.can_write(namespace_id) AND private.entry_visible(namespace_id, from_id) AND private.entry_visible(to_namespace_id, to_id)));


--
-- Name: link link_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY link_insert ON public.link FOR INSERT TO authenticated WITH CHECK ((private.can_write(namespace_id) AND ((to_namespace_id = namespace_id) OR private.can_read(to_namespace_id)) AND private.entry_visible(namespace_id, from_id) AND private.entry_visible(to_namespace_id, to_id)));


--
-- Name: link link_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY link_select ON public.link FOR SELECT TO authenticated USING ((private.can_read(namespace_id) AND private.entry_visible(namespace_id, from_id) AND private.entry_visible(to_namespace_id, to_id)));


--
-- Name: namespace_members members_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY members_select ON public.namespace_members FOR SELECT TO authenticated USING (private.can_see(namespace_id));


--
-- Name: namespace_members; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.namespace_members ENABLE ROW LEVEL SECURITY;

--
-- Name: namespaces; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.namespaces ENABLE ROW LEVEL SECURITY;

--
-- Name: namespaces namespaces_rename; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY namespaces_rename ON public.namespaces FOR UPDATE TO authenticated USING (((private.member_role(id) = ANY (ARRAY['owner'::text, 'admin'::text])) AND (private.namespace_state(id) = 'active'::text))) WITH CHECK (((private.member_role(id) = ANY (ARRAY['owner'::text, 'admin'::text])) AND (private.namespace_state(id) = 'active'::text)));


--
-- Name: namespaces namespaces_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY namespaces_select ON public.namespaces FOR SELECT TO authenticated USING (private.can_see(id));


--
-- Name: user_preferences prefs_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY prefs_insert ON public.user_preferences FOR INSERT TO authenticated WITH CHECK (((user_id = auth.uid()) AND ((default_namespace IS NULL) OR private.can_see(default_namespace))));


--
-- Name: user_preferences prefs_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY prefs_select ON public.user_preferences FOR SELECT TO authenticated USING ((user_id = auth.uid()));


--
-- Name: user_preferences prefs_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY prefs_update ON public.user_preferences FOR UPDATE TO authenticated USING ((user_id = auth.uid())) WITH CHECK (((user_id = auth.uid()) AND ((default_namespace IS NULL) OR private.can_see(default_namespace))));


--
-- Name: user_preferences; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.user_preferences ENABLE ROW LEVEL SECURITY;

--
-- Name: SCHEMA private; Type: ACL; Schema: -; Owner: -
--

GRANT USAGE ON SCHEMA private TO authenticated;
GRANT USAGE ON SCHEMA private TO service_role;


--
-- Name: SCHEMA public; Type: ACL; Schema: -; Owner: -
--

GRANT USAGE ON SCHEMA public TO anon;
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT USAGE ON SCHEMA public TO service_role;


--
-- Name: FUNCTION embed_model(); Type: ACL; Schema: private; Owner: -
--

GRANT ALL ON FUNCTION private.embed_model() TO authenticated;


--
-- Name: TABLE entry; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.entry TO service_role;
GRANT SELECT,INSERT ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.kind; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(kind) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.type; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(type) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.title; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(title) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.summary; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(summary) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.body; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(body) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.data; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(data) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.lane; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(lane) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.importance; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(importance) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.start_date; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(start_date) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.start_prec; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(start_prec) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.end_date; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(end_date) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.end_prec; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(end_prec) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.ongoing; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(ongoing) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.sort_start; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(sort_start) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.sort_end; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(sort_end) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.date_status; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(date_status) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.parent_id; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(parent_id) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.confidence; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(confidence) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.source; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(source) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.visibility; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(visibility) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.sensitive; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(sensitive) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.deleted; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(deleted) ON TABLE public.entry TO authenticated;


--
-- Name: COLUMN entry.private_to; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(private_to) ON TABLE public.entry TO authenticated;


--
-- Name: FUNCTION embed_text(e public.entry); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.embed_text(e public.entry) FROM PUBLIC;


--
-- Name: FUNCTION embedding_enqueue_missing(p_namespace uuid); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.embedding_enqueue_missing(p_namespace uuid) FROM PUBLIC;


--
-- Name: FUNCTION embedding_kick(); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.embedding_kick() FROM PUBLIC;


--
-- Name: FUNCTION entry_visible(ns uuid, eid text); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.entry_visible(ns uuid, eid text) FROM PUBLIC;
GRANT ALL ON FUNCTION private.entry_visible(ns uuid, eid text) TO authenticated;
GRANT ALL ON FUNCTION private.entry_visible(ns uuid, eid text) TO service_role;


--
-- Name: FUNCTION has_content(g uuid); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.has_content(g uuid) FROM PUBLIC;


--
-- Name: FUNCTION namespace_usage(g uuid); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.namespace_usage(g uuid) FROM PUBLIC;


--
-- Name: FUNCTION plan_floor(u uuid); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.plan_floor(u uuid) FROM PUBLIC;


--
-- Name: FUNCTION require_reason(p_reason text); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.require_reason(p_reason text) FROM PUBLIC;


--
-- Name: FUNCTION tg_entry_embed_enqueue(); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.tg_entry_embed_enqueue() FROM PUBLIC;


--
-- Name: FUNCTION tg_namespace_plan_embed(); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.tg_namespace_plan_embed() FROM PUBLIC;


--
-- Name: FUNCTION tg_user_plan_lapse(); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.tg_user_plan_lapse() FROM PUBLIC;


--
-- Name: FUNCTION backlinks(p_namespace uuid, p_id text, p_limit integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.backlinks(p_namespace uuid, p_id text, p_limit integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.backlinks(p_namespace uuid, p_id text, p_limit integer) TO authenticated;
GRANT ALL ON FUNCTION public.backlinks(p_namespace uuid, p_id text, p_limit integer) TO service_role;


--
-- Name: FUNCTION embedding_claim(p_limit integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.embedding_claim(p_limit integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.embedding_claim(p_limit integer) TO service_role;


--
-- Name: FUNCTION embedding_status(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.embedding_status() FROM PUBLIC;
GRANT ALL ON FUNCTION public.embedding_status() TO service_role;


--
-- Name: FUNCTION embedding_store(p_msg_id bigint, p_namespace uuid, p_entry text, p_model text, p_hash text, p_vec text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.embedding_store(p_msg_id bigint, p_namespace uuid, p_entry text, p_model text, p_hash text, p_vec text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.embedding_store(p_msg_id bigint, p_namespace uuid, p_entry text, p_model text, p_hash text, p_vec text) TO service_role;


--
-- Name: FUNCTION export_entries(p_namespace uuid, p_after text, p_limit integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.export_entries(p_namespace uuid, p_after text, p_limit integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.export_entries(p_namespace uuid, p_after text, p_limit integer) TO service_role;
GRANT ALL ON FUNCTION public.export_entries(p_namespace uuid, p_after text, p_limit integer) TO authenticated;


--
-- Name: FUNCTION export_history(p_namespace uuid, p_after bigint, p_limit integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.export_history(p_namespace uuid, p_after bigint, p_limit integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.export_history(p_namespace uuid, p_after bigint, p_limit integer) TO service_role;
GRANT ALL ON FUNCTION public.export_history(p_namespace uuid, p_after bigint, p_limit integer) TO authenticated;


--
-- Name: FUNCTION export_links(p_namespace uuid, p_after jsonb, p_limit integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.export_links(p_namespace uuid, p_after jsonb, p_limit integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.export_links(p_namespace uuid, p_after jsonb, p_limit integer) TO service_role;
GRANT ALL ON FUNCTION public.export_links(p_namespace uuid, p_after jsonb, p_limit integer) TO authenticated;


--
-- Name: FUNCTION list_notes(p_namespace uuid, p_kind text, p_status text[], p_tag text, p_assignee text, p_ready boolean, p_blocked boolean, p_limit integer, p_parent text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.list_notes(p_namespace uuid, p_kind text, p_status text[], p_tag text, p_assignee text, p_ready boolean, p_blocked boolean, p_limit integer, p_parent text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.list_notes(p_namespace uuid, p_kind text, p_status text[], p_tag text, p_assignee text, p_ready boolean, p_blocked boolean, p_limit integer, p_parent text) TO authenticated;
GRANT ALL ON FUNCTION public.list_notes(p_namespace uuid, p_kind text, p_status text[], p_tag text, p_assignee text, p_ready boolean, p_blocked boolean, p_limit integer, p_parent text) TO service_role;


--
-- Name: FUNCTION namespace_limits(p_namespace uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.namespace_limits(p_namespace uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.namespace_limits(p_namespace uuid) TO service_role;
GRANT ALL ON FUNCTION public.namespace_limits(p_namespace uuid) TO authenticated;


--
-- Name: FUNCTION recent_changes(p_namespaces uuid[], p_limit integer, p_actor text, p_since timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.recent_changes(p_namespaces uuid[], p_limit integer, p_actor text, p_since timestamp with time zone) TO anon;
GRANT ALL ON FUNCTION public.recent_changes(p_namespaces uuid[], p_limit integer, p_actor text, p_since timestamp with time zone) TO authenticated;
GRANT ALL ON FUNCTION public.recent_changes(p_namespaces uuid[], p_limit integer, p_actor text, p_since timestamp with time zone) TO service_role;


--
-- Name: FUNCTION revert_change(p_namespace uuid, p_change bigint, p_force boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.revert_change(p_namespace uuid, p_change bigint, p_force boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.revert_change(p_namespace uuid, p_change bigint, p_force boolean) TO authenticated;
GRANT ALL ON FUNCTION public.revert_change(p_namespace uuid, p_change bigint, p_force boolean) TO service_role;


--
-- Name: FUNCTION save_entry(p_namespace uuid, p_row jsonb, p_links jsonb, p_link_roles text[], p_reason text); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.save_entry(p_namespace uuid, p_row jsonb, p_links jsonb, p_link_roles text[], p_reason text) TO anon;
GRANT ALL ON FUNCTION public.save_entry(p_namespace uuid, p_row jsonb, p_links jsonb, p_link_roles text[], p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.save_entry(p_namespace uuid, p_row jsonb, p_links jsonb, p_link_roles text[], p_reason text) TO service_role;


--
-- Name: FUNCTION search_entries(p_namespaces uuid[], p_query text, p_kind text, p_lane text, p_from date, p_to date, p_min_importance integer, p_linked_to text, p_limit integer, p_query_vec text); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.search_entries(p_namespaces uuid[], p_query text, p_kind text, p_lane text, p_from date, p_to date, p_min_importance integer, p_linked_to text, p_limit integer, p_query_vec text) TO anon;
GRANT ALL ON FUNCTION public.search_entries(p_namespaces uuid[], p_query text, p_kind text, p_lane text, p_from date, p_to date, p_min_importance integer, p_linked_to text, p_limit integer, p_query_vec text) TO authenticated;
GRANT ALL ON FUNCTION public.search_entries(p_namespaces uuid[], p_query text, p_kind text, p_lane text, p_from date, p_to date, p_min_importance integer, p_linked_to text, p_limit integer, p_query_vec text) TO service_role;


--
-- Name: FUNCTION unresolved_links(p_namespace uuid, p_id text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.unresolved_links(p_namespace uuid, p_id text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.unresolved_links(p_namespace uuid, p_id text) TO authenticated;
GRANT ALL ON FUNCTION public.unresolved_links(p_namespace uuid, p_id text) TO service_role;


--
-- Name: TABLE embedding; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.embedding TO service_role;
GRANT SELECT ON TABLE public.embedding TO authenticated;


--
-- Name: TABLE history; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.history TO service_role;
GRANT SELECT ON TABLE public.history TO authenticated;


--
-- Name: SEQUENCE history_id_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.history_id_seq TO anon;
GRANT ALL ON SEQUENCE public.history_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.history_id_seq TO service_role;


--
-- Name: TABLE lane; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.lane TO service_role;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.lane TO authenticated;


--
-- Name: TABLE link; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.link TO service_role;
GRANT SELECT,INSERT,DELETE ON TABLE public.link TO authenticated;


--
-- Name: TABLE namespace_members; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.namespace_members TO service_role;
GRANT SELECT ON TABLE public.namespace_members TO authenticated;


--
-- Name: TABLE namespaces; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.namespaces TO service_role;
GRANT SELECT ON TABLE public.namespaces TO authenticated;


--
-- Name: COLUMN namespaces.name; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(name) ON TABLE public.namespaces TO authenticated;


--
-- Name: TABLE my_namespaces; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.my_namespaces TO service_role;
GRANT SELECT ON TABLE public.my_namespaces TO authenticated;


--
-- Name: TABLE user_preferences; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.user_preferences TO service_role;
GRANT SELECT,INSERT,UPDATE ON TABLE public.user_preferences TO authenticated;


--
-- Name: DEFAULT PRIVILEGES FOR SEQUENCES; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;


--
-- Name: DEFAULT PRIVILEGES FOR FUNCTIONS; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role;


--
-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO service_role;


--
-- PostgreSQL database dump complete
--



-- The queue the embedding worker reads.
select pgmq.create('embedding_jobs');

-- Sign-up: the person's own namespace is created when an auth user is.
create trigger on_auth_user_created after insert on auth.users for each row execute function private.handle_new_user();

-- Live updates to the viewer.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'entry') then
    alter publication supabase_realtime add table public.entry;
  end if;
end $$;

-- Settings and plan terms.
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('personal', 'seat_cap', '1', 'Members in the group', '2026-12-01 19:15:21.807526+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('family', 'seat_cap', '5', 'Seats, including the buyer', '2026-12-01 19:15:21.807526+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('team', 'seat_cap', '15', 'Seats, including the buyer', '2026-12-01 19:15:21.807526+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('personal', 'write_cap_month', '5000', 'PLACEHOLDER until the pricing decision', '2026-12-01 19:15:21.807526+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('family', 'write_cap_month', '10000', 'PLACEHOLDER until the pricing decision', '2026-12-01 19:15:21.807526+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('team', 'write_cap_month', '30000', 'PLACEHOLDER until the pricing decision', '2026-12-01 19:15:21.807526+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('family', 'scoped_private_write_cap_month', '2000', 'PLACEHOLDER: writes a month for each member''s private history scoped to the group', '2026-12-01 19:15:21.807526+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('team', 'scoped_private_write_cap_month', '2000', 'PLACEHOLDER: writes a month for each member''s private history scoped to the group', '2026-12-01 19:15:21.807526+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('personal', 'allowed_kinds', '["all"]', 'Note kinds the group may hold', '2026-12-01 19:15:21.807526+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('family', 'allowed_kinds', '["all"]', 'Note kinds the group may hold', '2026-12-01 19:15:21.807526+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('team', 'allowed_kinds', '["all"]', 'Note kinds the group may hold', '2026-12-01 19:15:21.807526+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('personal', 'rate_limit_per_minute', '120', 'PLACEHOLDER', '2026-12-01 19:15:21.807526+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('family', 'rate_limit_per_minute', '120', 'PLACEHOLDER', '2026-12-01 19:15:21.807526+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('team', 'rate_limit_per_minute', '240', 'PLACEHOLDER', '2026-12-01 19:15:21.807526+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('personal', 'embeddings', 'true', 'Whether the group''s entries are embedded for meaning search', '2026-12-01 19:15:22.411278+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('family', 'embeddings', 'true', 'Whether the group''s entries are embedded for meaning search', '2026-12-01 19:15:22.411278+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('team', 'embeddings', 'true', 'Whether the group''s entries are embedded for meaning search', '2026-12-01 19:15:22.411278+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('none', 'seat_cap', '1', 'Members in the group', '2026-12-01 19:15:23.427542+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('none', 'rate_limit_per_minute', '30', 'PLACEHOLDER', '2026-12-01 19:15:23.427542+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('none', 'embeddings', 'false', 'Whether the group''s entries are embedded for meaning search', '2026-12-01 19:15:23.427542+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('none', 'allowed_kinds', '[]', 'Nothing: no plan, no new pages', '2026-12-01 19:15:23.427542+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('none', 'write_cap_month', '0', 'Writes a month for the group (add, update, link)', '2026-12-01 19:15:23.427542+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('none', 'kind_caps', '{}', 'Most live notes of each kind the group may hold (kinds not named are unlimited)', '2026-12-01 19:15:23.427542+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('none', 'namespace_cap', '1', 'Namespaces the person may own (their home namespace counts)', '2026-12-01 19:15:24.496439+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('personal', 'namespace_cap', '1', 'Namespaces the person may own (their home namespace counts)', '2026-12-01 19:15:24.496439+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('family', 'namespace_cap', '3', 'Namespaces the person may own (their home namespace counts)', '2026-12-01 19:15:24.496439+00', NULL);
INSERT INTO private.plan_settings (plan, key, value, description, updated_at, updated_by) VALUES ('team', 'namespace_cap', '10', 'Namespaces the person may own (their home namespace counts)', '2026-12-01 19:15:24.496439+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('hierarchy.max_depth', '8', 'Deepest a parent chain may go (a root is depth 1)', '2026-12-01 19:15:23.362888+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('embedding.model', '"gte-small"', 'Embedding model stored with each vector and used for queries', '2026-12-01 19:15:24.083038+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('embedding.batch_size', '10', 'Entries embedded per call of the embed function', '2026-12-01 19:15:24.083038+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('embedding.max_attempts', '5', 'Tries per entry before the job is archived', '2026-12-01 19:15:24.083038+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('embedding.body_chars', '2000', 'How much of the body is embedded', '2026-12-01 19:15:24.083038+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('embedding.max_distance', '0.17', 'Cosine distance beyond which a meaning match is dropped. Provisional for gte-small (right answers 0.10 to 0.15, unrelated 0.20 and up on a small sample): recalibrate on the real data', '2026-12-01 19:15:24.083038+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('embedding.claim_seconds', '120', 'How long a claimed job is invisible to other workers', '2026-12-01 19:15:24.083038+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('picture.max_bytes', '5242880', 'Largest picture file in bytes (also the bucket limit; the web app shrinks bigger photos first, the MCP tool takes far less because a request body is capped)', '2026-12-01 19:15:25.416743+00', NULL);
delete from private.settings_history;
