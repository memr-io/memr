-- memr baseline schema. One file that replaces the 48 incremental migrations the hosted service grew; later changes are new files.
-- Applied after db/prelude.sql (which plays the part of Supabase's auth, storage and realtime) and before db/selfhost.sql.
-- Generated 2026-12-01 from the migrations by pg_dump of the public and private schemas, plus what pg_dump of those cannot carry
-- (extensions, the queue, triggers on auth.users, storage policies, the realtime publication, settings rows). No hosted schedules.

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
-- Name: begin_departure(uuid, uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.begin_departure(p_shared uuid, p_user uuid) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  update public.namespaces set state = 'read_only'
  where scope_namespace_id = p_shared and owner_user_id = p_user and state = 'active'
$$;


--
-- Name: beta_code_hash(text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.beta_code_hash(p_code text) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  select encode(extensions.digest(upper(regexp_replace(coalesce(p_code, ''), '[\s-]', '', 'g')), 'sha256'), 'hex')
$$;


--
-- Name: billing_note(text, text, text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.billing_note(p_event text, p_sub text, p_result text) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  update private.stripe_events set stripe_subscription_id = p_sub, result = p_result where id = p_event and result is null
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: blog_post; Type: TABLE; Schema: private; Owner: -
--

CREATE TABLE private.blog_post (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    slug text NOT NULL,
    title text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    keyword text DEFAULT ''::text NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    sources text[] DEFAULT '{}'::text[] NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    published_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid,
    CONSTRAINT blog_post_body_check CHECK ((length(body) <= 200000)),
    CONSTRAINT blog_post_check CHECK (((status = 'published'::text) = (published_at IS NOT NULL))),
    CONSTRAINT blog_post_description_check CHECK ((length(description) <= 300)),
    CONSTRAINT blog_post_keyword_check CHECK ((length(keyword) <= 120)),
    CONSTRAINT blog_post_slug_check CHECK (((slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'::text) AND (length(slug) <= 80))),
    CONSTRAINT blog_post_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'published'::text]))),
    CONSTRAINT blog_post_title_check CHECK (((length(TRIM(BOTH FROM title)) >= 1) AND (length(TRIM(BOTH FROM title)) <= 120)))
);


--
-- Name: blog_json(private.blog_post); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.blog_json(p private.blog_post) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  select jsonb_build_object(
    'id', p.id, 'slug', p.slug, 'title', p.title, 'description', p.description, 'keyword', p.keyword,
    'body', p.body, 'sources', to_jsonb(p.sources), 'status', p.status, 'published_at', p.published_at,
    'created_at', p.created_at, 'updated_at', p.updated_at,
    'words', coalesce(array_length(regexp_split_to_array(trim(p.body), '\s+'), 1), 0) * (length(trim(p.body)) > 0)::int)
$$;


--
-- Name: blog_log(text, private.blog_post, jsonb); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.blog_log(p_action text, p_post private.blog_post, p_old jsonb DEFAULT NULL::jsonb) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  insert into private.admin_actions (actor, action, target, old_value, new_value, reason)
  values (auth.uid(), p_action, p_post.id, p_old,
          jsonb_build_object('slug', p_post.slug, 'title', p_post.title, 'status', p_post.status, 'published_at', p_post.published_at),
          'blog: ' || p_action || ' ' || p_post.slug)
$$;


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
-- Name: email_kick(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.email_kick() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare u text; s text;
begin
  if not exists (select 1 from pg_extension where extname = 'supabase_vault')
     or not exists (select 1 from pg_extension where extname = 'pg_net') then return; end if;
  execute $q$select (select decrypted_secret from vault.decrypted_secrets where name = 'notify_url'),
                    (select decrypted_secret from vault.decrypted_secrets where name = 'notify_secret')$q$ into u, s;
  if u is null or s is null then return; end if;
  if not exists (select 1 from private.email_outbox
                  where sent_at is null and skipped is null and send_after <= now()) then return; end if;
  execute 'select net.http_post(url := $1, headers := $2, body := $3::jsonb)'
    using u, jsonb_build_object('content-type', 'application/json', 'x-notify-secret', s), '{}';
end $_$;


--
-- Name: embed_model(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.embed_model() RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select coalesce(private.setting('embedding.model') #>> '{}', 'gte-small')
$$;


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
-- Name: finish_namespace(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.finish_namespace(g uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare gr public.namespaces;
begin
  select * into gr from public.namespaces where id = g;
  if not found then return; end if;
  perform private.purge_namespace_content(g);
  if gr.kind = 'private' and gr.scope_namespace_id is null then
    -- The account lives on: its private namespace is emptied and goes back to the free plan.
    update public.namespaces set plan = 'none', state = 'active' where id = g;
  else
    delete from public.namespaces where id = g;
  end if;
end $$;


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
-- Name: is_platform_admin(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.is_platform_admin() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select coalesce(auth.uid() is not null
    and exists (select 1 from private.platform_admins where user_id = auth.uid()), false)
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
-- Name: lifecycle_next(text, timestamp with time zone); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.lifecycle_next(p_state text, p_since timestamp with time zone) RETURNS timestamp with time zone
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select case p_state
    when 'read_only'   then p_since + make_interval(days => (select (value #>> '{}')::int from private.settings where key = 'lifecycle.read_only_days'))
    when 'export_only' then p_since + make_interval(days => (select (value #>> '{}')::int from private.settings where key = 'lifecycle.export_only_days'))
    when 'hidden'      then p_since + make_interval(days => (select (value #>> '{}')::int from private.settings where key = 'lifecycle.hidden_days'))
  end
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
-- Name: on_user_confirmed(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.on_user_confirmed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if new.email_confirmed_at is not null and (tg_op = 'INSERT' or old.email_confirmed_at is null) then
    perform private.request_auto_trial(new.id);
  end if;
  return new;
end $$;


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
-- Name: personal_purge_on(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.personal_purge_on() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select coalesce((select value = 'true'::jsonb from private.settings where key = 'lifecycle.personal_purge_enabled'), false)
$$;


--
-- Name: picture_ok(text, boolean); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.picture_ok(p_name text, p_write boolean) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $_$
  select case
    when p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/]+/[^/]+$' then
      exists (
        select 1 from public.entry e
        where e.namespace_id = split_part(p_name, '/', 1)::uuid
          and e.id = split_part(p_name, '/', 2)
          and not e.deleted
          and (not p_write or private.can_write(e.namespace_id)))
    else false
  end
$_$;


--
-- Name: pictures_kick(boolean); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.pictures_kick(p_sweep boolean) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare u text; s text;
begin
  if not p_sweep and not exists (select 1 from private.picture_jobs where attempts < 10) then return; end if;
  if not exists (select 1 from pg_extension where extname = 'supabase_vault')
     or not exists (select 1 from pg_extension where extname = 'pg_net') then return; end if;
  execute $q$select (select decrypted_secret from vault.decrypted_secrets where name = 'pictures_url'),
                    (select decrypted_secret from vault.decrypted_secrets where name = 'pictures_secret')$q$ into u, s;
  if u is null or s is null then return; end if;
  execute 'select net.http_post(url := $1, headers := $2, body := $3::jsonb)'
    using u, jsonb_build_object('content-type', 'application/json', 'x-pictures-secret', s), jsonb_build_object('sweep', p_sweep)::text;
end $_$;


--
-- Name: plan_floor(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.plan_floor(u uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select case
    when exists (select 1 from private.platform_admins where user_id = u) then 'team'
    else coalesce((select plan from private.plan_grants where user_id = u), 'none')
  end
$$;


--
-- Name: plan_rank(text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.plan_rank(p text) RETURNS integer
    LANGUAGE sql IMMUTABLE
    AS $$ select case p when 'team' then 3 when 'family' then 2 when 'personal' then 1 else 0 end $$;


--
-- Name: purge_namespace_content(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.purge_namespace_content(g uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform set_config('memr.purging', 'on', true);
  delete from public.embedding where namespace_id = g;
  delete from public.link where namespace_id = g or to_namespace_id = g;
  delete from public.history where namespace_id = g;
  delete from public.entry where namespace_id = g;
  delete from private.write_counters where namespace_id = g;
  perform set_config('memr.purging', 'off', true);
end $$;


--
-- Name: queue_email(uuid, text, text, text, jsonb, timestamp with time zone); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.queue_email(p_user uuid, p_kind text, p_key text, p_sub text, p_data jsonb, p_after timestamp with time zone) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  insert into private.email_outbox (user_id, kind, dedupe_key, subscription_id, data, send_after)
  select p_user, p_kind, p_key, p_sub, coalesce(p_data, '{}'::jsonb), coalesce(p_after, now())
  where p_user is not null
    and not (p_kind in ('trial_ending', 'sub_ending_soon', 'sub_ended') and private.plan_floor(p_user) <> 'none')
  on conflict (dedupe_key) do nothing
$$;


--
-- Name: queue_lifecycle_notices(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.queue_lifecycle_notices() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  after timestamptz := now() + make_interval(mins => coalesce(private.int_setting('email.delay_minutes'), 2));
  r record;
begin
  insert into private.lifecycle_notices (namespace_id, state, kind, state_since)
  select id, state, 'stage_started', state_since
  from public.namespaces where state in ('read_only', 'export_only', 'hidden')
  on conflict do nothing;

  insert into private.lifecycle_notices (namespace_id, state, kind, state_since)
  select g.id, g.state, 'ending_soon', g.state_since
  from public.namespaces g
  where g.state in ('read_only', 'export_only', 'hidden')
    and now() >= g.state_since + make_interval(days => greatest(0,
          case g.state when 'read_only'   then private.int_setting('lifecycle.read_only_days')
                       when 'export_only' then private.int_setting('lifecycle.export_only_days')
                       else                    private.int_setting('lifecycle.hidden_days') end
          - coalesce(private.int_setting('lifecycle.reminder_days_before'), 0)))
  on conflict do nothing;

  -- Each notice still true goes to every member of the space (a space that follows another one, or a departed
  -- member's history, has none). sent_at on a notice means "handed to the outbox"; the outbox row records the send.
  for r in
    select n.namespace_id, n.state, n.kind, n.state_since, m.user_id
      from private.lifecycle_notices n
      join public.namespaces g on g.id = n.namespace_id and g.state = n.state and g.scope_namespace_id is null
      join public.namespace_members m on m.namespace_id = g.id
     where n.sent_at is null
  loop
    perform private.queue_email(r.user_id, case r.kind when 'stage_started' then 'ns_stage' else 'ns_ending_soon' end,
      'ns:' || r.kind || ':' || r.namespace_id || ':' || r.state || ':' || extract(epoch from r.state_since)::bigint || ':' || r.user_id,
      null,
      jsonb_build_object('namespace_id', r.namespace_id, 'state', r.state, 'state_since', r.state_since), after);
  end loop;
  update private.lifecycle_notices set sent_at = now() where sent_at is null;
end $$;


--
-- Name: queue_personal_purge_warnings(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.queue_personal_purge_warnings() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  purge_days int := coalesce(private.int_setting('lifecycle.personal_purge_days'), 90);
  warn_days  int := coalesce(private.int_setting('lifecycle.personal_warning_days'), 14);
  after      timestamptz := now() + make_interval(mins => coalesce(private.int_setting('email.delay_minutes'), 2));
  r record; n int := 0;
begin
  if not private.personal_purge_on() then return 0; end if;
  for r in
    select p.user_id, p.lapsed_at
      from private.user_plans p
      join public.namespaces g on g.owner_user_id = p.user_id and g.kind = 'private' and g.scope_namespace_id is null
     where p.plan = 'none' and p.lapsed_at is not null
       and now() >= p.lapsed_at + make_interval(days => greatest(0, purge_days - warn_days))
       and private.has_content(g.id)
  loop
    insert into private.email_outbox (user_id, kind, dedupe_key, data, send_after)
    values (r.user_id, 'personal_purge_warning', 'personal_purge:' || r.user_id || ':' || extract(epoch from r.lapsed_at)::bigint,
            jsonb_build_object('lapsed_at', r.lapsed_at, 'purge_at', r.lapsed_at + make_interval(days => purge_days)), after)
    on conflict (dedupe_key) do nothing;
    if found then n := n + 1; end if;
  end loop;
  return n;
end $$;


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
-- Name: rate_hit(text, integer, integer, integer); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.rate_hit(p_bucket text, p_limit integer, p_window integer, p_cost integer DEFAULT 1) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  w_len int := greatest(coalesce(p_window, 60), 1);
  w_epoch bigint := floor(extract(epoch from now()) / w_len)::bigint * w_len;
  n int;
begin
  insert into private.rate_counter as c (bucket, window_start, hits)
  values (p_bucket, to_timestamp(w_epoch), greatest(p_cost, 1))
  on conflict (bucket, window_start) do update set hits = c.hits + greatest(p_cost, 1)
  returning hits into n;
  return jsonb_build_object(
    'allowed', n <= p_limit, 'hits', n, 'limit', p_limit,
    'retry_after', greatest(ceil(w_epoch + w_len - extract(epoch from now()))::int, 1));
end $$;


--
-- Name: rate_prune(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.rate_prune() RETURNS integer
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  with d as (delete from private.rate_counter where window_start < now() - interval '1 hour' returning 1) select count(*)::int from d
$$;


--
-- Name: recompute_user_plan(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.recompute_user_plan(u uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  act text[] := array(select jsonb_array_elements_text(value) from private.settings where key = 'billing.active_statuses');
  best text;
begin
  if not exists (select 1 from auth.users where id = u) then return; end if;   -- the account is being deleted
  select s.plan into best from private.billing_subscriptions s
   where s.user_id = u and s.status = any (act)
   order by private.plan_rank(s.plan) desc limit 1;
  perform private.set_user_plan(u, coalesce(best, 'none'));
end $$;


--
-- Name: request_auto_trial(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.request_auto_trial(p_user uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare u text; s text;
begin
  if coalesce((select value from private.settings where key = 'billing.auto_trial'), 'false'::jsonb) <> 'true'::jsonb then return; end if;
  if exists (select 1 from private.billing_subscriptions where user_id = p_user) then return; end if;
  if not exists (select 1 from pg_extension where extname = 'supabase_vault')
     or not exists (select 1 from pg_extension where extname = 'pg_net') then return; end if;
  execute $q$select (select decrypted_secret from vault.decrypted_secrets where name = 'notify_url'),
                    (select decrypted_secret from vault.decrypted_secrets where name = 'notify_secret')$q$ into u, s;
  if u is null or s is null then return; end if;
  execute 'select net.http_post(url := $1, headers := $2, body := $3)'
    using regexp_replace(u, '/notify/?$', '/billing/auto-trial'),
          jsonb_build_object('content-type', 'application/json', 'x-notify-secret', s),
          jsonb_build_object('user_id', p_user);
exception when others then
  raise warning 'auto trial request for % failed: %', p_user, sqlerrm;
end $_$;


--
-- Name: require_admin(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.require_admin() RETURNS void
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not private.is_platform_admin() then raise exception 'admins only'; end if;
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
    AS $$
  select (select count(*) from public.namespace_members where namespace_id = g)::int
       + (select count(*) from public.namespace_invites
          where namespace_id = g and accepted_at is null and revoked_at is null and expires_at > now())::int
$$;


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
-- Name: subscription_emails(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.subscription_emails() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  act    text[] := array(select jsonb_array_elements_text(value) from private.settings where key = 'billing.active_statuses');
  after  timestamptz := now() + make_interval(mins => coalesce(private.int_setting('email.delay_minutes'), 2));
  is_on  boolean := new.status = any (act);
  was_on boolean;
  sub    text := new.stripe_subscription_id;
  t_days int := coalesce(private.int_setting('billing.trial_reminder_days'), 7);
  e_days int := coalesce(private.int_setting('billing.ending_reminder_days'), 7);
begin
  if new.user_id is null then return new; end if;

  -- Reminders: queued whenever the facts call for one; the key (end date) makes each one once only. None is
  -- queued when the end is already closer than the lead time: the email about the change says the date.
  if new.status = 'trialing' and new.trial_end is not null and new.trial_end - make_interval(days => t_days) > now() then
    perform private.queue_email(new.user_id, 'trial_ending',
      'trial_ending:' || sub || ':' || to_char(new.trial_end at time zone 'UTC', 'YYYY-MM-DD'), sub,
      jsonb_build_object('until', new.trial_end), new.trial_end - make_interval(days => t_days));
  end if;
  if is_on and new.status <> 'trialing' and new.cancel_at_period_end and new.current_period_end is not null
     and new.current_period_end - make_interval(days => e_days) > now() then
    perform private.queue_email(new.user_id, 'sub_ending_soon',
      'ending_soon:' || sub || ':' || to_char(new.current_period_end at time zone 'UTC', 'YYYY-MM-DD'), sub,
      jsonb_build_object('ends', new.current_period_end), new.current_period_end - make_interval(days => e_days));
  end if;

  if tg_op = 'INSERT' then
    if is_on then
      perform private.queue_email(new.user_id, 'sub_started', 'started:' || sub, sub,
        jsonb_build_object('plan', new.plan, 'status', new.status), after);
    end if;
    return new;
  end if;

  was_on := old.status = any (act);
  if is_on and not was_on then
    perform private.queue_email(new.user_id, 'sub_started', 'started:' || sub, sub,
      jsonb_build_object('plan', new.plan, 'status', new.status), after);
  elsif was_on and not is_on then
    perform private.queue_email(new.user_id, 'sub_ended', 'ended:' || sub, sub,
      jsonb_build_object('plan', new.plan, 'status', new.status,
                         'was_trial', old.status = 'trialing', 'no_card', old.no_card, 'gifted', old.gifted), after);
  elsif is_on then
    if new.plan is distinct from old.plan then
      perform private.queue_email(new.user_id, 'sub_plan_changed', 'plan:' || sub || ':' || new.plan || ':' || new.event_created, sub,
        jsonb_build_object('from', old.plan, 'to', new.plan), after);
    end if;
    if new.cancel_at_period_end and not old.cancel_at_period_end then
      perform private.queue_email(new.user_id, 'sub_canceling', 'canceling:' || sub || ':' || new.event_created, sub,
        jsonb_build_object('plan', new.plan, 'ends', coalesce(new.trial_end, new.current_period_end)), after);
    elsif old.cancel_at_period_end and not new.cancel_at_period_end then
      perform private.queue_email(new.user_id, 'sub_resumed', 'resumed:' || sub || ':' || new.event_created, sub,
        jsonb_build_object('plan', new.plan), after);
    end if;
    if new.trial_end is not null and new.trial_end > now()
       and ((old.trial_end is not null and new.trial_end > old.trial_end + interval '1 hour')
            or (old.trial_end is null and old.status = 'active')) then
      perform private.queue_email(new.user_id, 'sub_extended', 'extended:' || sub || ':' || to_char(new.trial_end at time zone 'UTC', 'YYYY-MM-DD'), sub,
        jsonb_build_object('plan', new.plan, 'from', coalesce(old.trial_end, old.current_period_end), 'until', new.trial_end), after);
    end if;
  end if;
  return new;
end $$;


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
-- Name: tg_invites_before_insert(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_invites_before_insert() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare gr public.namespaces; cap int;
begin
  perform pg_advisory_xact_lock(hashtextextended(new.namespace_id::text, 0));
  select * into gr from public.namespaces where id = new.namespace_id;
  if not found then raise exception 'namespace not found'; end if;
  if gr.state <> 'active' then raise exception 'the namespace is not active'; end if;
  cap := (private.namespace_setting(new.namespace_id, 'seat_cap') #>> '{}')::int;
  if cap is not null and private.seats_used(new.namespace_id) >= cap then
    raise exception 'seat cap reached (% seats)', cap;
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
-- Name: tg_platform_admin_plan(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.tg_platform_admin_plan() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform private.recompute_user_plan(case when tg_op = 'DELETE' then old.user_id else new.user_id end);
  return null;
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
-- Name: accept_namespace_invite(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.accept_namespace_invite(p_code text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare inv public.namespace_invites; gr public.namespaces; uid uuid := auth.uid();
begin
  if uid is null then raise exception 'sign in first'; end if;
  select * into inv from public.namespace_invites where code_hash = encode(extensions.digest(p_code, 'sha256'), 'hex');
  if not found or inv.accepted_at is not null or inv.revoked_at is not null or inv.expires_at <= now() then
    raise exception 'this invite is not valid';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(inv.namespace_id::text, 0));
  select * into gr from public.namespaces where id = inv.namespace_id;
  if gr.state <> 'active' then raise exception 'the namespace is not active'; end if;
  if exists (select 1 from public.namespace_members where namespace_id = inv.namespace_id and user_id = uid) then
    raise exception 'already a member';
  end if;
  -- Consume the invite first so it no longer counts as a pending seat, then take the seat. The
  -- conditions are checked again here, under the namespace lock, so one invite can only be used once
  -- even when two people accept it at the same moment.
  update public.namespace_invites set accepted_by = uid, accepted_at = now()
  where id = inv.id and accepted_at is null and revoked_at is null and expires_at > now();
  if not found then raise exception 'this invite is not valid'; end if;
  insert into public.namespace_members (namespace_id, user_id, role, invited_by)
  values (inv.namespace_id, uid, inv.role, inv.created_by);
  return inv.namespace_id;
end $$;


--
-- Name: account_delete_plan(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.account_delete_plan(p_user uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare blockers text[] := '{}'; r record;
begin
  if exists (select 1 from private.platform_admins where user_id = p_user) then
    blockers := blockers || 'You are a platform admin. Ask another admin to remove you from the admin list first.';
  end if;
  for r in
    select n.name from public.namespaces n
      join public.namespace_members m on m.namespace_id = n.id and m.user_id = p_user and m.role = 'owner'
     where n.kind = 'shared' and n.scope_namespace_id is null
       and exists (select 1 from public.namespace_members o where o.namespace_id = n.id and o.user_id <> p_user)
  loop
    blockers := blockers || format('"%s" has other members. Remove them, or delete the namespace, first.', r.name);
  end loop;
  return jsonb_build_object(
    'blockers', to_jsonb(blockers),
    'subscriptions', coalesce((select jsonb_agg(stripe_subscription_id) from private.billing_subscriptions
                                where user_id = p_user and status not in ('canceled', 'incomplete_expired')), '[]'::jsonb));
end $$;


--
-- Name: admin_beta_metrics(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_beta_metrics() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare w4 int := coalesce(private.int_setting('beta.week4_days'), 21); res jsonb;
begin
  perform private.require_admin();
  with beta_u as (
  select au.id, au.email, au.created_at, au.email_confirmed_at is not null as confirmed, g.id as namespace_id, g.plan,
         (select r.at from private.beta_redemptions r where r.user_id = au.id) as redeemed_at,
         (select min(e.created_at) from public.entry e where e.namespace_id = g.id and not e.deleted) as first_entry_at,
         (select min(e.created_at) from public.entry e
            where e.namespace_id = g.id and not e.deleted and e.type not in ('todo', 'scratch')) as first_long_term_at,
         coalesce((select sum(c.writes) from private.write_counters c where c.namespace_id = g.id), 0)::int as writes_total,
         (select max(h.at) from public.history h where h.namespace_id = g.id) as last_write_at,
         exists (select 1 from public.history h
                 where h.namespace_id = g.id and h.at >= au.created_at + make_interval(days => w4)) as week4_active,
         (select count(*) from private.feedback f where f.user_id = au.id)::int as feedback_count
  from auth.users au
  join public.namespaces g on g.owner_user_id = au.id and g.kind = 'private' and g.scope_namespace_id is null
  where not exists (select 1 from private.platform_admins pa where pa.user_id = au.id))
  select jsonb_build_object(
    'funnel', jsonb_build_object(
      'signed_up', count(*), 'confirmed', count(*) filter (where confirmed),
      'redeemed_code', count(*) filter (where redeemed_at is not null),
      'set_up', count(*) filter (where first_entry_at is not null),
      'first_memory_or_event', count(*) filter (where first_long_term_at is not null),
      'active_7d', count(*) filter (where last_write_at > now() - interval '7 days'),
      'week4_eligible', count(*) filter (where created_at <= now() - make_interval(days => w4)),
      'week4_active', count(*) filter (where created_at <= now() - make_interval(days => w4) and week4_active),
      'gave_feedback', count(*) filter (where feedback_count > 0)),
    'would_pay', coalesce((select jsonb_object_agg(would_pay, n) from (
        select would_pay, count(*)::int as n from private.feedback where would_pay is not null group by would_pay) p), '{}'::jsonb),
    'avg_rating', (select round(avg(rating), 2) from private.feedback where rating is not null),
    'users', coalesce(jsonb_agg(jsonb_build_object(
        'id', id, 'email', email, 'signed_up', created_at, 'confirmed', confirmed, 'plan', plan,
        'redeemed_at', redeemed_at, 'first_entry_at', first_entry_at, 'first_long_term_at', first_long_term_at,
        'writes_total', writes_total, 'last_write_at', last_write_at, 'week4_active', week4_active,
        'feedback_count', feedback_count) order by created_at desc), '[]'::jsonb))
  into res from beta_u;
  return res;
end $$;


--
-- Name: admin_billing(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_billing() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_active text[] := array(select jsonb_array_elements_text(value) from private.settings where key = 'billing.active_statuses');
  v_plans jsonb := (select value from private.settings where key = 'billing.plans');
begin
  perform private.require_admin();
  return jsonb_build_object(
    'mrr_cents', coalesce((select sum((v_plans -> s.plan ->> 'amount_cents')::int)
                           from private.billing_subscriptions s where s.status = any (v_active) and s.status <> 'trialing'), 0),
    'by_plan', coalesce((select jsonb_object_agg(plan, n) from (
                 select plan, count(*)::int as n from private.billing_subscriptions s
                 where s.status = any (v_active) group by plan) x), '{}'::jsonb),
    'by_status', coalesce((select jsonb_object_agg(status, n) from (
                 select status, count(*)::int as n from private.billing_subscriptions group by status) x), '{}'::jsonb),
    'canceling', (select count(*) from private.billing_subscriptions s
                  where s.status = any (v_active) and s.cancel_at_period_end)::int,
    'trials', (select count(*) from private.billing_subscriptions s where s.status = 'trialing')::int,
    'max_gift_months', (select (value #>> '{}')::int from private.settings where key = 'billing.gift_max_months'),
    'prices_ready', coalesce((select jsonb_object_agg(k, (v ->> 'price_id') is not null) from jsonb_each(v_plans) e(k, v)), '{}'::jsonb),
    'last_event_at', (select max(received_at) from private.stripe_events),
    'subscriptions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', s.stripe_subscription_id, 'user_id', s.user_id, 'email', u.email, 'customer', s.stripe_customer_id,
        'plan', s.plan, 'status', s.status,
        'amount_cents', case when s.status = 'trialing' then 0 else (v_plans -> s.plan ->> 'amount_cents')::int end,
        'list_cents', (v_plans -> s.plan ->> 'amount_cents')::int,
        'current_period_end', s.current_period_end, 'cancel_at_period_end', s.cancel_at_period_end,
        'trial_end', s.trial_end, 'gifted', s.gifted, 'no_card', s.no_card,
        'namespace_name', g.name, 'namespace_state', g.state, 'state_since', g.state_since,
        'next_at', private.lifecycle_next(g.state, g.state_since), 'updated_at', s.updated_at)
        order by s.updated_at desc)
      from private.billing_subscriptions s
      left join auth.users u on u.id = s.user_id
      left join public.namespaces g on g.id = s.namespace_id), '[]'::jsonb),
    'lapsing', coalesce((
      select jsonb_agg(jsonb_build_object(
        'namespace_id', g.id, 'name', g.name, 'plan', g.plan, 'state', g.state, 'state_since', g.state_since,
        'next_at', private.lifecycle_next(g.state, g.state_since), 'owner', u.email,
        'seats_used', private.seats_used(g.id)) order by g.state_since)
      from public.namespaces g left join auth.users u on u.id = g.billing_owner
      where g.kind = 'shared' and g.state <> 'active'), '[]'::jsonb),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object('id', e.id, 'type', e.type, 'at', e.received_at,
                                          'subscription', e.stripe_subscription_id, 'result', e.result) order by e.received_at desc)
      from (select * from private.stripe_events order by received_at desc limit 50) e), '[]'::jsonb));
end $$;


--
-- Name: admin_blog_delete(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_blog_delete(p_slug text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare p private.blog_post;
begin
  perform private.require_admin();
  select * into p from private.blog_post where slug = p_slug for update;
  if not found then raise exception 'no post with the slug "%"', p_slug; end if;
  if p.status = 'published' then raise exception 'unpublish the post before deleting it'; end if;
  delete from private.blog_post where id = p.id;
  perform private.blog_log('deleted', p);
end $$;


--
-- Name: admin_blog_get(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_blog_get(p_slug text) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare p private.blog_post;
begin
  perform private.require_admin();
  select * into p from private.blog_post where slug = p_slug;
  if not found then raise exception 'no post with the slug "%"', p_slug; end if;
  return private.blog_json(p);
end $$;


--
-- Name: admin_blog_list(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_blog_list() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform private.require_admin();
  return coalesce((select jsonb_agg(private.blog_json(p) - 'body' order by coalesce(p.published_at, p.updated_at) desc)
                   from private.blog_post p), '[]'::jsonb);
end $$;


--
-- Name: admin_blog_publish(text, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_blog_publish(p_slug text, p_at timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare p private.blog_post; old jsonb;
begin
  perform private.require_admin();
  select * into p from private.blog_post where slug = p_slug for update;
  if not found then raise exception 'no post with the slug "%"', p_slug; end if;
  if length(trim(p.description)) = 0 then raise exception 'add a description before publishing'; end if;
  if length(trim(p.body)) = 0 then raise exception 'the post has no text'; end if;
  if p.body like '%[VERIFY%' then raise exception 'there is still a [VERIFY: ...] marker in the text'; end if;
  old := jsonb_build_object('status', p.status, 'published_at', p.published_at);
  update private.blog_post set status = 'published', published_at = coalesce(p_at, now()), updated_at = now(), updated_by = auth.uid()
  where id = p.id returning * into p;
  perform private.blog_log('published', p, old);
  return private.blog_json(p);
end $$;


--
-- Name: admin_blog_save(text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_blog_save(p_slug text, p_fields jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  p private.blog_post;
  f jsonb := coalesce(p_fields, '{}'::jsonb);
  new_slug text := nullif(trim(f ->> 'slug'), '');
begin
  perform private.require_admin();
  if p_slug is null or p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then raise exception 'the slug must be lowercase words joined by hyphens'; end if;
  select * into p from private.blog_post where slug = p_slug for update;
  if not found then
    if nullif(trim(f ->> 'title'), '') is null then raise exception 'a new post needs a title'; end if;
    insert into private.blog_post (slug, title, description, keyword, body, sources, updated_by)
    values (p_slug, trim(f ->> 'title'), coalesce(f ->> 'description', ''), coalesce(f ->> 'keyword', ''), coalesce(f ->> 'body', ''),
            coalesce(array(select jsonb_array_elements_text(f -> 'sources')), '{}'), auth.uid())
    returning * into p;
    perform private.blog_log('created', p);
  else
    if new_slug is not null and new_slug <> p.slug then
      if p.status = 'published' then raise exception 'a published post keeps its address; unpublish it first'; end if;
      if new_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then raise exception 'the slug must be lowercase words joined by hyphens'; end if;
    end if;
    update private.blog_post set
      slug = coalesce(new_slug, slug),
      title = coalesce(nullif(trim(f ->> 'title'), ''), title),
      description = case when f ? 'description' then coalesce(f ->> 'description', '') else description end,
      keyword = case when f ? 'keyword' then coalesce(f ->> 'keyword', '') else keyword end,
      body = case when f ? 'body' then coalesce(f ->> 'body', '') else body end,
      sources = case when f ? 'sources' then coalesce(array(select jsonb_array_elements_text(f -> 'sources')), '{}') else sources end,
      updated_at = now(), updated_by = auth.uid()
    where id = p.id returning * into p;
  end if;
  return private.blog_json(p);
end $_$;


--
-- Name: admin_blog_unpublish(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_blog_unpublish(p_slug text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare p private.blog_post; old jsonb;
begin
  perform private.require_admin();
  select * into p from private.blog_post where slug = p_slug for update;
  if not found then raise exception 'no post with the slug "%"', p_slug; end if;
  old := jsonb_build_object('status', p.status, 'published_at', p.published_at);
  update private.blog_post set status = 'draft', published_at = null, updated_at = now(), updated_by = auth.uid()
  where id = p.id returning * into p;
  perform private.blog_log('unpublished', p, old);
  return private.blog_json(p);
end $$;


--
-- Name: admin_check(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_check() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$ select private.is_platform_admin() $$;


--
-- Name: admin_create_beta_code(text, text, integer, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_create_beta_code(p_note text, p_plan text, p_expires_days integer, p_reason text) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare raw text; code text; cid uuid; r text := private.require_reason(p_reason); pl text := coalesce(nullif(p_plan, ''), 'personal');
begin
  perform private.require_admin();
  if pl not in ('personal', 'family', 'team') then raise exception 'plan must be personal, family or team'; end if;
  raw := upper(encode(extensions.gen_random_bytes(8), 'hex'));
  code := 'BETA-' || substr(raw, 1, 4) || '-' || substr(raw, 5, 4) || '-' || substr(raw, 9, 4) || '-' || substr(raw, 13, 4);
  insert into private.beta_codes (code_hash, plan, expires_at, note, created_by)
  values (private.beta_code_hash(code), pl,
          case when p_expires_days is null then null else now() + make_interval(days => p_expires_days) end,
          coalesce(p_note, ''), auth.uid())
  returning id into cid;
  insert into private.admin_actions (actor, action, target, old_value, new_value, reason)
  values (auth.uid(), 'create_beta_code', cid, null, jsonb_build_object('note', coalesce(p_note, ''), 'plan', pl), r);
  return code;
end $$;


--
-- Name: admin_create_shared_namespace(uuid, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_create_shared_namespace(p_user uuid, p_name text, p_plan text, p_reason text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare gid uuid; r text := private.require_reason(p_reason);
begin
  perform private.require_admin();
  if not exists (select 1 from auth.users where id = p_user) then raise exception 'user not found'; end if;
  gid := public.create_shared_namespace(p_name, p_plan, p_user, null);
  insert into private.admin_actions (actor, action, target, old_value, new_value, reason)
  values (auth.uid(), 'create_shared_namespace', gid, null,
          jsonb_build_object('plan', p_plan, 'name', p_name, 'owner', p_user), r);
  return gid;
end $$;


--
-- Name: admin_delete_user(uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_delete_user(p_user uuid, p_confirm_email text, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare r text := private.require_reason(p_reason); mail text; gone uuid[];
begin
  perform private.require_admin();
  if p_user = auth.uid() then raise exception 'you cannot delete yourself'; end if;
  if exists (select 1 from private.platform_admins where user_id = p_user) then
    raise exception 'an admin cannot be deleted; remove them from the admin list first';
  end if;
  select email into mail from auth.users where id = p_user;
  if not found then raise exception 'user not found'; end if;
  if lower(trim(coalesce(p_confirm_email, ''))) is distinct from lower(coalesce(mail, '')) then
    raise exception 'the confirmation email does not match';
  end if;
  if exists (select 1 from public.namespaces g
             where g.kind = 'shared' and g.billing_owner = p_user
               and exists (select 1 from private.billing_subscriptions s
                           where s.namespace_id = g.id and s.status not in ('canceled', 'incomplete_expired'))) then
    raise exception 'this user pays for a shared namespace with a live subscription; cancel it first';
  end if;
  if exists (select 1 from public.namespaces g
             where g.kind = 'shared' and g.billing_owner = p_user
               and exists (select 1 from public.namespace_members m where m.namespace_id = g.id and m.user_id <> p_user)) then
    raise exception 'this user pays for a shared namespace that has other members; move billing to someone else first';
  end if;
  select coalesce(array_agg(id), '{}') into gone from public.namespaces where kind = 'shared' and billing_owner = p_user;
  insert into private.admin_actions (actor, action, target, old_value, new_value, reason)
  values (auth.uid(), 'delete_user', p_user, jsonb_build_object('email', mail, 'deleted_namespaces', to_jsonb(gone)), null, r);
  delete from public.namespaces where id = any (gone) or scope_namespace_id = any (gone);
  delete from auth.users where id = p_user;
end $$;


--
-- Name: admin_email_outbox(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_email_outbox(p_limit integer DEFAULT 100) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform private.require_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', o.id, 'kind', o.kind, 'email', u.email, 'subscription', o.subscription_id, 'send_after', o.send_after,
      'sent_at', o.sent_at, 'skipped', o.skipped, 'attempts', o.attempts, 'last_error', o.last_error) order by o.id desc)
    from (select * from private.email_outbox order by id desc limit greatest(1, least(coalesce(p_limit, 100), 500))) o
    left join auth.users u on u.id = o.user_id), '[]'::jsonb);
end $$;


--
-- Name: admin_grant_plan(uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_grant_plan(p_user uuid, p_plan text, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare r text := private.require_reason(p_reason); old record;
begin
  perform private.require_admin();
  if p_plan not in ('personal', 'family', 'team') then raise exception 'unknown plan'; end if;
  if not exists (select 1 from auth.users where id = p_user) then raise exception 'user not found'; end if;
  if exists (select 1 from private.platform_admins where user_id = p_user) then
    raise exception 'admins already have every plan; there is nothing to grant';
  end if;
  select * into old from private.plan_grants where user_id = p_user;
  insert into private.plan_grants (user_id, plan, reason, granted_by) values (p_user, p_plan, r, auth.uid())
  on conflict (user_id) do update set plan = excluded.plan, reason = excluded.reason, granted_by = excluded.granted_by, created_at = now();
  perform private.recompute_user_plan(p_user);
  insert into private.admin_actions (actor, action, target, old_value, new_value, reason)
  values (auth.uid(), 'plan_comp', p_user, case when old.user_id is null then null else jsonb_build_object('plan', old.plan) end,
          jsonb_build_object('plan', p_plan), r);
end $$;


--
-- Name: admin_list_beta_codes(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_list_beta_codes() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform private.require_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'note', c.note, 'plan', c.plan, 'used', c.uses > 0,
      'expires_at', c.expires_at, 'revoked_at', c.revoked_at, 'created_at', c.created_at,
      'redeemed_by', coalesce((select jsonb_agg(u.email order by r.at)
                               from private.beta_redemptions r join auth.users u on u.id = r.user_id
                               where r.code_id = c.id), '[]'::jsonb)) order by c.created_at desc)
    from private.beta_codes c), '[]'::jsonb);
end $$;


--
-- Name: admin_list_beta_requests(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_list_beta_requests() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform private.require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', r.id, 'email', r.email, 'note', r.note, 'created_at', r.created_at, 'handled_at', r.handled_at,
      'signed_up', exists (select 1 from auth.users u where lower(u.email) = r.email)) order by r.handled_at is not null, r.created_at)
    from private.beta_requests r), '[]'::jsonb);
end $$;


--
-- Name: admin_list_feedback(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_list_feedback(p_limit integer DEFAULT 100) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform private.require_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', f.id, 'at', f.at, 'email', u.email, 'rating', f.rating, 'would_pay', f.would_pay,
      'price_note', f.price_note, 'message', f.message, 'page', f.page) order by f.id desc)
    from (select * from private.feedback order by id desc limit least(greatest(coalesce(p_limit, 100), 1), 500)) f
    left join auth.users u on u.id = f.user_id), '[]'::jsonb);
end $$;


--
-- Name: admin_list_users(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_list_users() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform private.require_admin();
  return coalesce((
    select jsonb_agg(u.row order by u.created_at desc)
    from (
      select au.created_at, jsonb_build_object(
        'id', au.id,
        'email', au.email,
        'created_at', au.created_at,
        'last_sign_in_at', au.last_sign_in_at,
        'confirmed', au.email_confirmed_at is not null,
        'locked', coalesce(au.banned_until > now(), false),
        'is_admin', exists (select 1 from private.platform_admins pa where pa.user_id = au.id),
        'comp', (select jsonb_build_object('plan', pg.plan, 'reason', pg.reason, 'since', pg.created_at)
                   from private.plan_grants pg where pg.user_id = au.id),
        'personal', (
          select jsonb_build_object('namespace_id', g.id, 'plan', g.plan, 'state', g.state)
                 || private.namespace_usage(g.id)
          from public.namespaces g where g.owner_user_id = au.id and g.kind = 'private' and g.scope_namespace_id is null),
        'shared', coalesce((
          select jsonb_agg(jsonb_build_object(
                   'namespace_id', g.id, 'name', g.name, 'plan', g.plan, 'state', g.state, 'role', m.role,
                   'state_since', g.state_since, 'next_at', private.lifecycle_next(g.state, g.state_since),
                   'billing_owner', g.billing_owner = au.id,
                   'seats_used', private.seats_used(g.id),
                   'seat_cap', (private.namespace_setting(g.id, 'seat_cap') #>> '{}')::int)
                 || private.namespace_usage(g.id) order by g.created_at)
          from public.namespace_members m join public.namespaces g on g.id = m.namespace_id
          where m.user_id = au.id and g.kind = 'shared'), '[]'::jsonb),
        'subscriptions', coalesce((
          select jsonb_agg(jsonb_build_object('plan', s.plan, 'status', s.status,
                   'current_period_end', s.current_period_end, 'cancel_at_period_end', s.cancel_at_period_end)
                 order by s.updated_at desc)
          from private.billing_subscriptions s where s.user_id = au.id), '[]'::jsonb)
      ) as row
      from auth.users au
    ) u), '[]'::jsonb);
end $$;


--
-- Name: admin_overview(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_overview() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform private.require_admin();
  return jsonb_build_object(
    'users', (select count(*) from auth.users)::int,
    'active_30d', (select count(*) from auth.users where last_sign_in_at > now() - interval '30 days')::int,
    'plans', coalesce((select jsonb_object_agg(plan, n) from (
               select private.user_plan(u.id) as plan, count(*)::int as n from auth.users u group by 1) p), '{}'::jsonb),
    'writes_month', coalesce((select sum(writes) from private.write_counters
                              where month = date_trunc('month', now())::date), 0)::int);
end $$;


--
-- Name: admin_recent_actions(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_recent_actions(p_limit integer DEFAULT 50) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform private.require_admin();
  return coalesce((select jsonb_agg(row_to_json(a)::jsonb || jsonb_build_object('actor_email', u.email) order by a.id desc)
    from (select * from private.admin_actions order by id desc limit least(greatest(coalesce(p_limit, 50), 1), 200)) a
    left join auth.users u on u.id = a.actor), '[]'::jsonb);
end $$;


--
-- Name: admin_revoke_beta_code(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_revoke_beta_code(p_code uuid, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare r text := private.require_reason(p_reason);
begin
  perform private.require_admin();
  update private.beta_codes set revoked_at = now() where id = p_code and revoked_at is null;
  if found then
    insert into private.admin_actions (actor, action, target, old_value, new_value, reason)
    values (auth.uid(), 'revoke_beta_code', p_code, null, null, r);
  end if;
end $$;


--
-- Name: admin_revoke_plan(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_revoke_plan(p_user uuid, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare r text := private.require_reason(p_reason); old record;
begin
  perform private.require_admin();
  delete from private.plan_grants where user_id = p_user returning * into old;
  if old.user_id is null then raise exception 'this person has no complimentary plan'; end if;
  perform private.recompute_user_plan(p_user);
  insert into private.admin_actions (actor, action, target, old_value, new_value, reason)
  values (auth.uid(), 'plan_comp_revoke', p_user, jsonb_build_object('plan', old.plan), null, r);
end $$;


--
-- Name: admin_set_beta_request_handled(bigint, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_set_beta_request_handled(p_id bigint, p_handled boolean) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  perform private.require_admin();
  update private.beta_requests set handled_at = case when p_handled then now() end, handled_by = case when p_handled then auth.uid() end
  where id = p_id;
end $$;


--
-- Name: admin_set_user_locked(uuid, boolean, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_set_user_locked(p_user uuid, p_locked boolean, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare r text := private.require_reason(p_reason); was timestamptz; mail text;
begin
  perform private.require_admin();
  if p_user = auth.uid() then raise exception 'you cannot lock yourself'; end if;
  if exists (select 1 from private.platform_admins where user_id = p_user) then
    raise exception 'an admin cannot be locked; remove them from the admin list first';
  end if;
  select banned_until, email into was, mail from auth.users where id = p_user;
  if not found then raise exception 'user not found'; end if;
  if p_locked = coalesce(was > now(), false) then return; end if;
  update auth.users set banned_until = case when p_locked then 'infinity'::timestamptz else null end where id = p_user;
  if p_locked then delete from auth.sessions where user_id = p_user; end if;
  insert into private.admin_actions (actor, action, target, old_value, new_value, reason)
  values (auth.uid(), case when p_locked then 'lock_user' else 'unlock_user' end, p_user,
          jsonb_build_object('email', mail, 'locked', not p_locked), jsonb_build_object('email', mail, 'locked', p_locked), r);
end $$;


--
-- Name: admin_user_costs(date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_user_costs(p_month date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  m date := date_trunc('month', coalesce(p_month, now()))::date;
  r_storage numeric := coalesce(private.setting('cost.storage_per_gb_month') #>> '{}', '0')::numeric;
  r_egress  numeric := coalesce(private.setting('cost.egress_per_gb') #>> '{}', '0')::numeric;
  r_invoke  numeric := coalesce(private.setting('cost.invocation_per_million') #>> '{}', '0')::numeric;
  f_pct     numeric := coalesce(private.setting('cost.stripe_percent') #>> '{}', '0')::numeric;
  f_fixed   numeric := coalesce(private.setting('cost.stripe_fixed_cents') #>> '{}', '0')::numeric;
  plans jsonb := (select value from private.settings where key = 'billing.plans');
  result jsonb;
begin
  perform private.require_admin();
  with owner_of as (
    select g.id as namespace_id, case when g.kind = 'shared' then g.billing_owner else g.owner_user_id end as user_id
    from public.namespaces g),
  stored as (
    select o.user_id, sum(s.bytes)::bigint as storage_bytes, sum(s.entries)::int as entries, sum(s.embeddings)::int as embeddings
    from owner_of o
    cross join lateral (
      select coalesce((select sum(pg_column_size(e.*)) from public.entry e where e.namespace_id = o.namespace_id), 0)
           + coalesce((select sum(pg_column_size(l.*)) from public.link l where l.namespace_id = o.namespace_id), 0)
           + coalesce((select sum(pg_column_size(h.*)) from public.history h where h.namespace_id = o.namespace_id), 0)
           + coalesce((select sum(pg_column_size(b.*)) from public.embedding b where b.namespace_id = o.namespace_id), 0) as bytes,
             (select count(*) from public.entry e where e.namespace_id = o.namespace_id and not e.deleted) as entries,
             (select count(*) from public.embedding b where b.namespace_id = o.namespace_id) as embeddings) s
    where o.user_id is not null
    group by o.user_id),
  traffic as (
    select user_id, sum(invocations)::int as invocations, sum(ms)::bigint as ms, sum(response_bytes)::bigint as egress_bytes
    from private.usage_daily where day >= m and day < (m + interval '1 month')::date group by user_id),
  revenue as (
    select s.user_id,
           sum(coalesce(((plans -> s.plan) ->> 'amount_cents')::numeric, 0)) as revenue_cents,
           count(*) as charges
    from private.billing_subscriptions s
    where s.status = 'active' and not coalesce(s.gifted, false)
    group by s.user_id),
  rows as (
    select u.id, u.email, pg.plan,
           exists (select 1 from private.platform_admins a where a.user_id = u.id) as is_admin,
           coalesce(t.invocations, 0) as invocations, coalesce(t.ms, 0) as ms, coalesce(t.egress_bytes, 0) as egress_bytes,
           coalesce(st.storage_bytes, 0) as storage_bytes, coalesce(st.entries, 0) as entries, coalesce(st.embeddings, 0) as embeddings,
           coalesce(v.revenue_cents, 0) as revenue_cents,
           round(coalesce(v.revenue_cents * f_pct / 100 + v.charges * f_fixed, 0), 2) as fee_cents
    from auth.users u
    left join public.namespaces pg on pg.owner_user_id = u.id and pg.kind = 'private' and pg.scope_namespace_id is null
    left join traffic t on t.user_id = u.id
    left join stored st on st.user_id = u.id
    left join revenue v on v.user_id = u.id),
  priced as (
    select rows.*,
           round(storage_bytes / 1e9 * r_storage * 100, 4) as storage_cents,
           round(egress_bytes / 1e9 * r_egress * 100, 4) as egress_cents,
           round(invocations / 1e6 * r_invoke * 100, 4) as invocation_cents
    from rows)
  select jsonb_build_object(
    'month', m,
    'rates', jsonb_build_object('storage_per_gb_month', r_storage, 'egress_per_gb', r_egress, 'invocation_per_million', r_invoke, 'stripe_percent', f_pct, 'stripe_fixed_cents', f_fixed),
    'totals', jsonb_build_object(
      'users', count(*), 'invocations', coalesce(sum(invocations), 0), 'egress_bytes', coalesce(sum(egress_bytes), 0),
      'storage_bytes', coalesce(sum(storage_bytes), 0),
      'cost_cents', round(coalesce(sum(storage_cents + egress_cents + invocation_cents), 0), 2),
      'revenue_cents', coalesce(sum(revenue_cents), 0), 'fee_cents', coalesce(sum(fee_cents), 0),
      'margin_cents', round(coalesce(sum(revenue_cents - fee_cents - storage_cents - egress_cents - invocation_cents), 0), 2)),
    'users', coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'email', email, 'plan', plan, 'is_admin', is_admin, 'invocations', invocations, 'ms', ms, 'egress_bytes', egress_bytes,
      'storage_bytes', storage_bytes, 'entries', entries, 'embeddings', embeddings,
      'storage_cents', storage_cents, 'egress_cents', egress_cents, 'invocation_cents', invocation_cents,
      'cost_cents', round(storage_cents + egress_cents + invocation_cents, 4),
      'revenue_cents', revenue_cents, 'fee_cents', fee_cents,
      'margin_cents', round(revenue_cents - fee_cents - storage_cents - egress_cents - invocation_cents, 4))
      order by storage_cents + egress_cents + invocation_cents desc), '[]'::jsonb))
  into result from priced;
  return result;
end $$;


--
-- Name: advance_lifecycle(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.advance_lifecycle() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare r record; dur int; nxt text; n int := 0;
begin
  for r in select id, state, state_since from public.namespaces
           where state in ('read_only', 'export_only', 'hidden') for update
  loop
    dur := case r.state when 'read_only'   then private.int_setting('lifecycle.read_only_days')
                        when 'export_only' then private.int_setting('lifecycle.export_only_days')
                        else                    private.int_setting('lifecycle.hidden_days') end;
    if now() >= r.state_since + make_interval(days => dur) then
      nxt := case r.state when 'read_only' then 'export_only' when 'export_only' then 'hidden' else 'deleted' end;
      if nxt = 'deleted' then
        perform private.finish_namespace(r.id);
      else
        update public.namespaces set state = nxt where id = r.id;
      end if;
      n := n + 1;
    end if;
  end loop;
  perform private.queue_lifecycle_notices();
  return n;
end $$;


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
-- Name: billing_admin_log(uuid, text, uuid, jsonb, jsonb, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.billing_admin_log(p_actor uuid, p_action text, p_target uuid, p_old jsonb, p_new jsonb, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare r text := private.require_reason(p_reason);
begin
  if not exists (select 1 from private.platform_admins where user_id = p_actor) then raise exception 'admins only'; end if;
  if p_action not like 'sub\_%' then raise exception 'not a subscription action'; end if;
  insert into private.admin_actions (actor, action, target, old_value, new_value, reason)
  values (p_actor, p_action, p_target, p_old, p_new, r);
end $$;


--
-- Name: billing_admin_state(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.billing_admin_state(p_user uuid, p_sub text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  with who as (
    select coalesce(p_user, (select user_id from private.billing_subscriptions where stripe_subscription_id = p_sub)) as uid)
  select jsonb_build_object(
    'user_id', (select uid from who),
    'customer', (select stripe_customer_id from private.billing_customers where user_id = (select uid from who)),
    'email', (select email from auth.users where id = (select uid from who)),
    'subscription', (select to_jsonb(s) - 'event_created' from private.billing_subscriptions s
                     where s.stripe_subscription_id = p_sub
                        or (p_sub is null and s.user_id = (select uid from who) and s.status = any (array(select jsonb_array_elements_text(value) from private.settings where key = 'billing.active_statuses')))
                     order by s.updated_at desc limit 1),
    'seats_used', (select private.seats_used(s.namespace_id) from private.billing_subscriptions s
                   where s.stripe_subscription_id = p_sub and s.namespace_id is not null),
    'seat_caps', coalesce((select jsonb_object_agg(plan, (value #>> '{}')::int) from private.plan_settings where key = 'seat_cap'), '{}'::jsonb),
    'max_months', (select (value #>> '{}')::int from private.settings where key = 'billing.gift_max_months'))
$$;


--
-- Name: billing_apply(text, text, bigint, uuid, text, text, text, text, timestamp with time zone, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.billing_apply(p_event_id text, p_event_type text, p_event_created bigint, p_user uuid, p_customer text, p_sub text, p_plan text, p_status text, p_period_end timestamp with time zone, p_cancel boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  uid uuid := p_user;
  active boolean;
  gid uuid;
  prev record;
  outcome text := 'ok';
begin
  insert into private.stripe_events (id, type) values (p_event_id, p_event_type) on conflict do nothing;
  if not found then return jsonb_build_object('result', 'duplicate'); end if;
  if p_plan not in ('personal', 'family', 'team') then raise exception 'unknown plan %', p_plan; end if;

  if uid is null and p_customer is not null then
    select user_id into uid from private.billing_customers where stripe_customer_id = p_customer;
  end if;
  if uid is null or not exists (select 1 from auth.users where id = uid) then
    perform private.billing_note(p_event_id, p_sub, 'unknown_user');
    return jsonb_build_object('result', 'unknown_user');
  end if;

  select * into prev from private.billing_subscriptions where stripe_subscription_id = p_sub;
  if found and prev.event_created > p_event_created then
    perform private.billing_note(p_event_id, p_sub, 'stale');
    return jsonb_build_object('result', 'stale');
  end if;

  if p_customer is not null then perform public.billing_save_customer(uid, p_customer); end if;

  active := p_status = any (array(select jsonb_array_elements_text(value) from private.settings where key = 'billing.active_statuses'));

  select id into gid from public.namespaces where kind = 'private' and scope_namespace_id is null and owner_user_id = uid;
  if gid is null then raise exception 'person has no private namespace'; end if;

  -- The plan belongs to the person: an active subscription sets it, an ended one clears it (only if it is
  -- the plan that subscription gave). Their namespaces and everything in them are kept either way.
  if active then
    perform private.set_user_plan(uid, p_plan);
  elsif private.user_plan(uid) = p_plan then
    perform private.set_user_plan(uid, 'none');
  end if;

  insert into private.billing_subscriptions as s (stripe_subscription_id, user_id, stripe_customer_id, plan, status,
      current_period_end, cancel_at_period_end, namespace_id, event_created, updated_at)
  values (p_sub, uid, p_customer, p_plan, p_status, p_period_end, coalesce(p_cancel, false), gid, p_event_created, now())
  on conflict (stripe_subscription_id) do update set
      user_id = excluded.user_id, stripe_customer_id = excluded.stripe_customer_id, plan = excluded.plan,
      status = excluded.status, current_period_end = excluded.current_period_end,
      cancel_at_period_end = excluded.cancel_at_period_end, namespace_id = excluded.namespace_id,
      event_created = excluded.event_created, updated_at = now();

  perform private.billing_note(p_event_id, p_sub, outcome);
  return jsonb_build_object('result', outcome, 'namespace_id', gid, 'plan', p_plan, 'active', active);
end $$;


--
-- Name: billing_card_added(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.billing_card_added(p_customer text) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare n int;
begin
  update private.billing_subscriptions set no_card = false
   where stripe_customer_id = p_customer and no_card;
  get diagnostics n = row_count;
  return n;
end $$;


--
-- Name: billing_config(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.billing_config() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from private.settings where key like 'billing.%'
$$;


--
-- Name: billing_delete_row(uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.billing_delete_row(p_actor uuid, p_sub text, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare s record; r text := private.require_reason(p_reason);
begin
  if not exists (select 1 from private.platform_admins where user_id = p_actor) then raise exception 'admins only'; end if;
  select * into s from private.billing_subscriptions where stripe_subscription_id = p_sub;
  if not found then raise exception 'subscription not found'; end if;
  if s.status not in ('canceled', 'incomplete_expired') then
    raise exception 'this subscription is still live (%); cancel it first', s.status;
  end if;
  insert into private.admin_actions (actor, action, target, old_value, new_value, reason)
  values (p_actor, 'sub_delete_row', s.user_id,
          jsonb_build_object('subscription', p_sub, 'plan', s.plan, 'status', s.status), null, r);
  delete from private.email_outbox where subscription_id = p_sub and sent_at is null;
  delete from private.billing_subscriptions where stripe_subscription_id = p_sub;
end $$;


--
-- Name: billing_record_trial(text, timestamp with time zone, boolean, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.billing_record_trial(p_sub text, p_trial_end timestamp with time zone, p_gifted boolean, p_no_card boolean) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update private.billing_subscriptions
     set trial_end = p_trial_end, gifted = gifted or coalesce(p_gifted, false), no_card = coalesce(p_no_card, false)
   where stripe_subscription_id = p_sub;
end $$;


--
-- Name: billing_save_customer(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.billing_save_customer(p_user uuid, p_customer text) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  insert into private.billing_customers (user_id, stripe_customer_id) values (p_user, p_customer)
  on conflict (user_id) do nothing
$$;


--
-- Name: billing_save_setting(text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.billing_save_setting(p_key text, p_value jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if p_key not like 'billing.%' then raise exception 'only billing.* settings can be saved here'; end if;
  update private.settings set value = p_value, updated_at = now() where key = p_key;
  if not found then raise exception 'unknown setting %', p_key; end if;
end $$;


--
-- Name: billing_user_state(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.billing_user_state(p_user uuid) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select jsonb_build_object(
    'customer', (select stripe_customer_id from private.billing_customers where user_id = p_user),
    'confirmed', (select email_confirmed_at is not null from auth.users where id = p_user),
    'beta_closed', coalesce((select value from private.settings where key = 'beta.closed') = 'true'::jsonb, false),
    'had_subscription', exists (select 1 from private.billing_subscriptions s where s.user_id = p_user),
    'active_subscription', exists (
      select 1 from private.billing_subscriptions s
      where s.user_id = p_user
        and s.status = any (array(select jsonb_array_elements_text(value) from private.settings where key = 'billing.active_statuses'))))
$$;


--
-- Name: blog_post(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.blog_post(p_slug text) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select private.blog_json(p) - 'sources' - 'id' - 'status' - 'created_at'
  from private.blog_post p where p.slug = p_slug and p.status = 'published' and p.published_at <= now()
$$;


--
-- Name: blog_posts(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.blog_posts() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select coalesce(jsonb_agg(private.blog_json(p) - 'body' - 'sources' - 'id' - 'status' - 'created_at' order by p.published_at desc), '[]'::jsonb)
  from private.blog_post p where p.status = 'published' and p.published_at <= now()
$$;


--
-- Name: create_namespace(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_namespace(p_name text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare uid uuid := auth.uid(); a jsonb; gid uuid;
begin
  if uid is null then raise exception 'sign in first'; end if;
  perform pg_advisory_xact_lock(hashtextextended('create_namespace:' || uid::text, 0));
  a := private.namespace_allowance(uid);
  if coalesce((a ->> 'cap')::int, 0) <= (a ->> 'owned')::int and not private.is_platform_admin() then
    raise exception 'your % plan allows % namespace(s) and you own %; upgrade your plan to add more',
      a ->> 'plan', a ->> 'cap', a ->> 'owned';
  end if;
  insert into public.namespaces (name, kind, owner_user_id, plan, billing_owner, created_by)
  values (trim(p_name), 'shared', uid, 'none', uid, uid) returning id into gid;
  insert into public.namespace_members (namespace_id, user_id, role) values (gid, uid, 'owner');
  return gid;
end $$;


--
-- Name: create_namespace_invite(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_namespace_invite(p_namespace uuid, p_role text DEFAULT 'member'::text) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare code text; days int := coalesce(private.int_setting('invite.expiry_days'), 14);
begin
  if coalesce(private.member_role(p_namespace), 'none') not in ('owner', 'admin') then
    raise exception 'only an owner or admin can invite';
  end if;
  code := translate(encode(extensions.gen_random_bytes(18), 'base64'), '+/=', '-_');
  insert into public.namespace_invites (namespace_id, code_hash, role, created_by, expires_at)
  values (p_namespace, encode(extensions.digest(code, 'sha256'), 'hex'), p_role, auth.uid(),
          now() + make_interval(days => days));
  return code;
end $$;


--
-- Name: create_shared_namespace(text, text, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_shared_namespace(p_name text, p_plan text, p_billing_owner uuid, p_subscription_ref text DEFAULT NULL::text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare gid uuid;
begin
  if p_plan not in ('family', 'team') then raise exception 'plan must be family or team'; end if;
  if p_subscription_ref is not null then
    select id into gid from public.namespaces where subscription_ref = p_subscription_ref;
    if found then return gid; end if;
  end if;
  perform private.raise_user_plan(p_billing_owner, p_plan);
  insert into public.namespaces (name, kind, plan, owner_user_id, billing_owner, created_by, subscription_ref)
  values (p_name, 'shared', p_plan, p_billing_owner, p_billing_owner, p_billing_owner, p_subscription_ref) returning id into gid;
  insert into public.namespace_members (namespace_id, user_id, role, invited_by) values (gid, p_billing_owner, 'owner', p_billing_owner);
  return gid;
end $$;


--
-- Name: delete_namespace(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_namespace(p_namespace uuid, p_confirm_name text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare ns public.namespaces;
begin
  select * into ns from public.namespaces where id = p_namespace;
  if not found or coalesce(private.member_role(p_namespace), 'none') <> 'owner' then
    raise exception 'only the owner can delete a namespace';
  end if;
  if ns.kind <> 'shared' or ns.scope_namespace_id is not null then
    raise exception 'your private namespace cannot be deleted';
  end if;
  if lower(btrim(coalesce(p_confirm_name, ''))) <> lower(btrim(ns.name)) then
    raise exception 'the name you typed does not match';
  end if;
  if exists (select 1 from public.namespace_members where namespace_id = p_namespace and user_id <> auth.uid()) then
    raise exception 'remove the other members first';
  end if;
  if exists (select 1 from private.billing_subscriptions s
              where s.namespace_id = p_namespace and s.status not in ('canceled', 'incomplete_expired')) then
    raise exception 'this namespace has a live subscription; cancel it first';
  end if;
  delete from public.namespaces where id = p_namespace or scope_namespace_id = p_namespace;
end $$;


--
-- Name: email_claim(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.email_claim(p_limit integer DEFAULT 20) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  max_age  int := coalesce(private.int_setting('email.max_age_days'), 3);
  max_try  int := coalesce(private.int_setting('email.max_attempts'), 5);
  cfg      jsonb := (select jsonb_object_agg(key, value) from private.settings
                     where key in ('email.enabled', 'email.from', 'email.reply_to', 'billing.plans', 'billing.active_statuses',
                                   'lifecycle.read_only_days', 'lifecycle.export_only_days', 'lifecycle.hidden_days',
                                   'lifecycle.personal_purge_enabled', 'lifecycle.personal_purge_days'));
  out      jsonb;
begin
  update private.email_outbox
     set skipped = case when attempts >= max_try then 'gave up after ' || attempts || ' attempts' else 'too old' end,
         data = data - 'code'
   where sent_at is null and skipped is null
     and (attempts >= max_try or send_after < now() - make_interval(days => max_age));

  if coalesce(cfg -> 'email.enabled', 'false'::jsonb) <> 'true'::jsonb then
    return jsonb_build_object('settings', cfg, 'emails', '[]'::jsonb);
  end if;

  with picked as (
    select id from private.email_outbox
     where sent_at is null and skipped is null and send_after <= now()
       and (claimed_at is null or claimed_at < now() - interval '10 minutes')
     order by send_after, id
     limit greatest(1, least(coalesce(p_limit, 20), 100))
     for update skip locked),
  claimed as (
    update private.email_outbox o set claimed_at = now(), attempts = o.attempts + 1
      from picked where o.id = picked.id
    returning o.*)
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'kind', c.kind, 'data', c.data, 'send_after', c.send_after, 'created_at', c.created_at,
           'email', coalesce(c.to_email, u.email),
           'subscription', (select to_jsonb(s) - 'event_created' - 'stripe_customer_id'
                              from private.billing_subscriptions s where s.stripe_subscription_id = c.subscription_id),
           'namespace', case
              when c.kind in ('ns_stage', 'ns_ending_soon') then
                (select jsonb_build_object('name', g.name, 'kind', g.kind, 'state', g.state, 'state_since', g.state_since,
                                           'next_at', private.lifecycle_next(g.state, g.state_since),
                                           'owner', g.owner_user_id = c.user_id)
                   from public.namespaces g where g.id = (c.data ->> 'namespace_id')::uuid)
              when c.kind = 'ns_invite' then null
              else
                (select jsonb_build_object('name', g.name, 'kind', g.kind, 'state', g.state,
                                           'next_at', private.lifecycle_next(g.state, g.state_since))
                   from private.billing_subscriptions s join public.namespaces g on g.id = s.namespace_id
                  where s.stripe_subscription_id = c.subscription_id) end,
           'account', case when c.kind = 'personal_purge_warning' then
                (select jsonb_build_object('plan', p.plan, 'lapsed_at', p.lapsed_at)
                   from private.user_plans p where p.user_id = c.user_id) end
           ) order by c.send_after, c.id), '[]'::jsonb)
    into out
    from claimed c left join auth.users u on u.id = c.user_id;
  return jsonb_build_object('settings', cfg, 'emails', out);
end $$;


--
-- Name: email_done(bigint, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.email_done(p_id bigint, p_outcome text, p_note text DEFAULT NULL::text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if p_outcome = 'sent' then
    update private.email_outbox set sent_at = now(), provider_id = p_note, last_error = null, claimed_at = null, data = data - 'code' where id = p_id;
  elsif p_outcome = 'skipped' then
    update private.email_outbox set skipped = coalesce(nullif(p_note, ''), 'skipped'), claimed_at = null, data = data - 'code' where id = p_id;
  elsif p_outcome = 'failed' then
    update private.email_outbox set last_error = left(coalesce(p_note, 'failed'), 1000), claimed_at = null where id = p_id;
  else
    raise exception 'outcome must be sent, skipped or failed';
  end if;
end $$;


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
-- Name: invite_by_email(uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.invite_by_email(p_namespace uuid, p_role text, p_email text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  mail text := lower(btrim(coalesce(p_email, '')));
  code text; inv uuid; ns_name text; who text;
  cap int := coalesce(private.int_setting('invite.emails_per_day'), 20);
begin
  if mail !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(mail) > 254 then raise exception 'that does not look like an email address'; end if;
  if coalesce(private.member_role(p_namespace), 'none') not in ('owner', 'admin') then raise exception 'only an owner or admin can invite'; end if;
  if (select count(*) from private.email_outbox
       where kind = 'ns_invite' and (data ->> 'namespace_id')::uuid = p_namespace and created_at > now() - interval '24 hours') >= cap then
    raise exception 'too many invite emails today; try again tomorrow, or share an invite code instead';
  end if;
  code := public.create_namespace_invite(p_namespace, p_role);   -- checks the role, the seat cap and the namespace state
  select id into inv from public.namespace_invites where code_hash = encode(extensions.digest(code, 'sha256'), 'hex');
  select name into ns_name from public.namespaces where id = p_namespace;
  select coalesce(nullif(btrim(raw_user_meta_data ->> 'full_name'), ''), email) into who from auth.users where id = auth.uid();
  insert into private.email_outbox (user_id, to_email, kind, dedupe_key, data)
  values (null, mail, 'ns_invite', 'ns_invite:' || inv,
          jsonb_build_object('namespace_id', p_namespace, 'namespace', ns_name, 'role', p_role, 'code', code, 'inviter', who));
end $_$;


--
-- Name: lapse_namespace(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.lapse_namespace(p_namespace uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update public.namespaces set state = 'read_only'
  where id = p_namespace and state = 'active' and scope_namespace_id is null;
  if not found then raise exception 'namespace not found, not active, or follows another namespace'; end if;
end $$;


--
-- Name: leave_namespace(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.leave_namespace(p_namespace uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare gr public.namespaces; r text := private.member_role(p_namespace); uid uuid := auth.uid();
begin
  select * into gr from public.namespaces where id = p_namespace;
  if r is null then raise exception 'not a member'; end if;
  if gr.owner_user_id = uid then raise exception 'you own this namespace, so you cannot leave it'; end if;
  if r = 'owner' and not exists (select 1 from public.namespace_members where namespace_id = p_namespace and role = 'owner' and user_id <> uid) then
    raise exception 'the last owner cannot leave';
  end if;
  delete from public.namespace_members where namespace_id = p_namespace and user_id = uid;
  -- Their private entries go with them.
  update public.entry set deleted = true where namespace_id = p_namespace and private_to = uid and not deleted;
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
-- Name: mcp_ip_failed(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mcp_ip_failed(p_ip text) RETURNS jsonb
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select private.rate_hit('ipfail:' || left(p_ip, 64),
    coalesce((private.setting('mcp.ip_failed_auth_per_minute') #>> '{}')::int, 60), 60, 1)
$$;


--
-- Name: mcp_rate_check(uuid, text, uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mcp_rate_check(p_user uuid, p_client text DEFAULT NULL::text, p_namespace uuid DEFAULT NULL::uuid, p_cost integer DEFAULT 1) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  ns uuid;
  ns_limit int; user_limit int; client_limit int;
  r jsonb;
begin
  -- The namespace this request works in: the one asked for if the person belongs to it, else their private one.
  if p_namespace is not null then
    select m.namespace_id into ns from public.namespace_members m where m.namespace_id = p_namespace and m.user_id = p_user;
  end if;
  if ns is null then
    select n.id into ns from public.namespaces n where n.owner_user_id = p_user and n.kind = 'private' and n.scope_namespace_id is null;
  end if;

  ns_limit := coalesce((private.namespace_setting(ns, 'rate_limit_per_minute') #>> '{}')::int,
                       (private.setting('mcp.rate_limit_default') #>> '{}')::int, 60);
  user_limit := coalesce((private.setting('mcp.user_rate_limit_per_minute') #>> '{}')::int, 300);
  client_limit := coalesce((private.setting('mcp.client_rate_limit_per_minute') #>> '{}')::int, 120);

  r := private.rate_hit('user:' || p_user, user_limit, 60, p_cost);
  if not (r ->> 'allowed')::boolean then return r || jsonb_build_object('scope', 'user'); end if;
  if p_client is not null and p_client <> '' then
    r := private.rate_hit('client:' || p_user || ':' || left(p_client, 100), client_limit, 60, p_cost);
    if not (r ->> 'allowed')::boolean then return r || jsonb_build_object('scope', 'client'); end if;
  end if;
  if ns is not null then
    r := private.rate_hit('ns:' || ns, ns_limit, 60, p_cost);
    if not (r ->> 'allowed')::boolean then return r || jsonb_build_object('scope', 'namespace', 'namespace', ns); end if;
  end if;
  return r || jsonb_build_object('scope', 'ok');
end $$;


--
-- Name: move_entries_to_namespace(text[], uuid, uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.move_entries_to_namespace(p_ids text[], p_from uuid, p_to uuid, p_with_children boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare ids text[]; n int; clash text; stray text; dropped int; pics int; uid uuid := auth.uid();
begin
  if uid is null then raise exception 'sign in first'; end if;
  if p_from = p_to then raise exception 'choose a different namespace'; end if;
  if not (private.can_write(p_from) and private.can_write(p_to)) then
    raise exception 'you need write access to both namespaces';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('move:' || p_from::text, 0));

  if p_with_children then
    with recursive t as (
      select e.id from public.entry e where e.namespace_id = p_from and e.id = any(p_ids)
      union
      select c.id from public.entry c join t on c.parent_id = t.id where c.namespace_id = p_from)
    select array_agg(id) into ids from t;
  else
    ids := p_ids;
  end if;
  select count(*) into n from public.entry where namespace_id = p_from and id = any(ids);
  if n is distinct from cardinality(ids) then raise exception 'some of those entries are not in the source namespace'; end if;
  if exists (select 1 from public.entry where namespace_id = p_from and id = any(ids)
                and private_to is not null and private_to is distinct from uid) then
    raise exception 'some of those entries are private to someone else';
  end if;

  select e.id into stray from public.entry e where e.namespace_id = p_from and e.id = any(ids)
     and e.parent_id is not null and not (e.parent_id = any(ids)) limit 1;
  if stray is not null then raise exception '% sits inside a page that is not being moved; move the page too', stray; end if;
  select c.id into stray from public.entry c where c.namespace_id = p_from and c.parent_id = any(ids) and not (c.id = any(ids)) limit 1;
  if stray is not null then raise exception '% sits inside a moved page; move it too (or use with children)', stray; end if;
  select e.id into clash from public.entry e where e.namespace_id = p_to and e.id = any(ids) limit 1;
  if clash is not null then raise exception 'an entry with the id % already exists in the destination', clash; end if;

  select l.from_id || ' -> ' || l.to_id || ' (' || l.role || ')' into stray from public.link l
   where l.role <> 'mention' and l.namespace_id = p_from and l.to_namespace_id = p_from
     and ((l.from_id = any(ids)) <> (l.to_id = any(ids))) limit 1;
  if stray is not null then raise exception 'unlink first: % crosses the boundary', stray; end if;
  delete from public.link l where l.role = 'mention' and l.namespace_id = p_from and l.to_namespace_id = p_from
     and ((l.from_id = any(ids)) <> (l.to_id = any(ids)));
  get diagnostics dropped = row_count;

  -- Pictures: queue the copy of each file into the new namespace's folder for the Edge Function.
  insert into private.picture_jobs (from_path, to_path)
  select e.data -> 'picture' ->> 'path', p_to::text || '/' || e.id || '/' || regexp_replace(e.data -> 'picture' ->> 'path', '^.*/', '')
    from public.entry e
   where e.namespace_id = p_from and e.id = any(ids) and e.data ? 'picture'
  on conflict (to_path) do nothing;
  get diagnostics pics = row_count;

  perform set_config('memr.moving', 'on', true);
  update public.entry set namespace_id = p_to,
    data = case when data ? 'picture'
      then jsonb_set(data, '{picture,path}', to_jsonb(p_to::text || '/' || id || '/' || regexp_replace(data -> 'picture' ->> 'path', '^.*/', '')))
      else data end
   where namespace_id = p_from and id = any(ids);
  perform set_config('memr.moving', 'off', true);
  return jsonb_build_object('moved', n, 'mention_links_dropped', dropped, 'pictures_to_copy', pics);
end $$;


--
-- Name: my_billing(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.my_billing() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  with cfg as (
    select (select value from private.settings where key = 'billing.plans') as plans,
           coalesce((select value from private.settings where key = 'billing.sellable_plans'), '[]'::jsonb) as sellable,
           coalesce((select value from private.settings where key = 'beta.closed') = 'true'::jsonb, false) as closed,
           coalesce((select (value #>> '{}')::int from private.settings where key = 'billing.trial_days'), 0) as trial_days)
  select case when auth.uid() is null then null else jsonb_build_object(
    'beta_closed', (select closed from cfg),
    'trial_days', (select trial_days from cfg),
    'trial_eligible', private.plan_floor(auth.uid()) = 'none'
                      and not exists (select 1 from private.billing_subscriptions where user_id = auth.uid()),
    'comp', case when private.plan_floor(auth.uid()) = 'none' then null else jsonb_build_object(
              'plan', private.plan_floor(auth.uid()),
              'admin', exists (select 1 from private.platform_admins where user_id = auth.uid())) end,
    'has_customer', exists (select 1 from private.billing_customers where user_id = auth.uid()),
    'subscriptions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'plan', s.plan, 'status', s.status, 'current_period_end', s.current_period_end,
        'cancel_at_period_end', s.cancel_at_period_end, 'namespace_id', s.namespace_id,
        'trial_end', s.trial_end, 'no_card', s.no_card, 'gifted', s.gifted,
        'amount_cents', ((select plans from cfg) -> s.plan ->> 'amount_cents')::int,
        'currency', (select plans from cfg) -> s.plan ->> 'currency',
        'interval', (select plans from cfg) -> s.plan ->> 'interval') order by s.updated_at desc)
      from private.billing_subscriptions s where s.user_id = auth.uid()), '[]'::jsonb),
    'namespaces', coalesce((
      select jsonb_agg(jsonb_build_object(
        'namespace_id', g.id, 'name', g.name, 'kind', g.kind, 'role', m.role, 'plan', g.plan, 'state', g.state,
        'state_since', g.state_since, 'next_at', private.lifecycle_next(g.state, g.state_since),
        'billing_owner', g.billing_owner = auth.uid(), 'limits', public.namespace_limits(g.id))
        order by g.kind desc, g.created_at)
      from public.namespace_members m join public.namespaces g on g.id = m.namespace_id
      where m.user_id = auth.uid() and g.scope_namespace_id is null), '[]'::jsonb),
    'plans', coalesce((
      select jsonb_object_agg(e.key, jsonb_build_object(
        'name', e.value ->> 'name', 'amount_cents', e.value -> 'amount_cents',
        'currency', e.value ->> 'currency', 'interval', e.value ->> 'interval',
        'sellable', cfg.sellable ? e.key and not cfg.closed,
        'available', (e.value ->> 'price_id') is not null and cfg.sellable ? e.key and not cfg.closed))
      from cfg, jsonb_each(cfg.plans) e), '{}'::jsonb)) end
$$;


--
-- Name: my_namespace_allowance(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.my_namespace_allowance() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select case when auth.uid() is null then null
              else private.namespace_allowance(auth.uid()) || jsonb_build_object('admin', private.is_platform_admin()) end
$$;


--
-- Name: namespace_export_allowed(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.namespace_export_allowed(p_namespace uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select private.is_member(p_namespace) and private.namespace_state(p_namespace) in ('active', 'read_only', 'export_only')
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
-- Name: namespace_roster(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.namespace_roster(p_namespace uuid) RETURNS TABLE(user_id uuid, email text, display_name text, role text, joined_at timestamp with time zone, is_you boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select m.user_id,
         u.email::text,
         nullif(btrim(coalesce(u.raw_user_meta_data ->> 'full_name', '')), ''),
         m.role,
         m.created_at,
         m.user_id = auth.uid()
    from public.namespace_members m
    join auth.users u on u.id = m.user_id
   where m.namespace_id = p_namespace
     and private.can_see(p_namespace)
   order by case m.role when 'owner' then 0 when 'admin' then 1 when 'member' then 2 else 3 end, m.created_at
$$;


--
-- Name: picture_job_done(bigint); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.picture_job_done(p_id bigint) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$ delete from private.picture_jobs where id = p_id $$;


--
-- Name: picture_job_failed(bigint); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.picture_job_failed(p_id bigint) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$ update private.picture_jobs set attempts = attempts + 1 where id = p_id $$;


--
-- Name: picture_jobs_claim(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.picture_jobs_claim(p_limit integer DEFAULT 20) RETURNS TABLE(id bigint, from_path text, to_path text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select j.id, j.from_path, j.to_path from private.picture_jobs j where j.attempts < 10 order by j.id limit greatest(p_limit, 1)
$$;


--
-- Name: picture_orphans(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.picture_orphans(p_limit integer DEFAULT 200) RETURNS text[]
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare keep interval := make_interval(days => coalesce((private.setting('picture.keep_days') #>> '{}')::int, 30)); r text[];
begin
  if to_regclass('storage.objects') is null then return '{}'; end if;
  execute $q$
    with recent as (
      select h.before -> 'data' -> 'picture' ->> 'path' as p from public.history h where h.tbl in ('event', 'entity') and h.at > now() - $1
      union
      select h.after -> 'data' -> 'picture' ->> 'path' from public.history h where h.tbl in ('event', 'entity') and h.at > now() - $1
      union select j.from_path from private.picture_jobs j
      union select j.to_path from private.picture_jobs j)
    select coalesce(array_agg(o.name), '{}') from (
      select s.name from storage.objects s
       where s.bucket_id = 'entry-pictures' and s.created_at < now() - $1
         and not exists (select 1 from public.entry e where e.data -> 'picture' ->> 'path' = s.name)
         and s.name not in (select p from recent where p is not null)
       order by s.created_at limit $2) o $q$
  into r using keep, greatest(p_limit, 1);
  return r;
end $_$;


--
-- Name: public_plans(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.public_plans() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  with cfg as (
    select (select value from private.settings where key = 'billing.plans') as plans,
           coalesce((select value from private.settings where key = 'billing.sellable_plans'), '[]'::jsonb) as sellable,
           coalesce((select value from private.settings where key = 'beta.closed') = 'true'::jsonb, false) as closed,
           coalesce((select (value #>> '{}')::int from private.settings where key = 'billing.trial_days'), 0) as trial_days)
  select jsonb_build_object(
    'beta_closed', (select closed from cfg),
    'trial_days', (select trial_days from cfg),
    'plans', coalesce((select jsonb_object_agg(e.key, jsonb_build_object(
      'name', e.value ->> 'name', 'amount_cents', e.value -> 'amount_cents', 'interval', e.value ->> 'interval',
      'sellable', cfg.sellable ? e.key and not cfg.closed))
    from cfg, jsonb_each(cfg.plans) e), '{}'::jsonb))
$$;


--
-- Name: purge_account(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.purge_account(p_user uuid, p_confirm_email text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare mail text; plan jsonb := public.account_delete_plan(p_user); gone uuid[];
begin
  select email into mail from auth.users where id = p_user;
  if not found then raise exception 'user not found'; end if;
  if lower(btrim(coalesce(p_confirm_email, ''))) is distinct from lower(coalesce(mail, '')) then raise exception 'the confirmation email does not match'; end if;
  if jsonb_array_length(plan -> 'blockers') > 0 then raise exception '%', plan -> 'blockers' ->> 0; end if;
  select coalesce(array_agg(n.id), '{}') into gone
    from public.namespaces n join public.namespace_members m on m.namespace_id = n.id and m.user_id = p_user and m.role = 'owner'
   where n.kind = 'shared' and n.scope_namespace_id is null;
  insert into private.admin_actions (actor, action, target, old_value, new_value, reason)
  values (p_user, 'delete_account', p_user, jsonb_build_object('deleted_namespaces', to_jsonb(gone)), null, 'self-service account deletion');
  delete from public.namespaces where id = any (gone) or scope_namespace_id = any (gone);
  delete from auth.users where id = p_user;   -- private namespace, memberships, plan, preferences and outbox rows go with it
end $$;


--
-- Name: purge_lapsed_personal(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.purge_lapsed_personal() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  purge_days int := coalesce(private.int_setting('lifecycle.personal_purge_days'), 90);
  min_notice int := coalesce(private.int_setting('lifecycle.personal_min_notice_days'), 7);
  r record; n int := 0;
begin
  if not private.personal_purge_on() then return 0; end if;
  perform private.queue_personal_purge_warnings();
  for r in
    select p.user_id, g.id as ns
      from private.user_plans p
      join public.namespaces g on g.owner_user_id = p.user_id and g.kind = 'private' and g.scope_namespace_id is null
     where p.plan = 'none' and p.lapsed_at is not null
       and now() >= p.lapsed_at + make_interval(days => purge_days)
       and exists (select 1 from private.email_outbox o
                    where o.dedupe_key = 'personal_purge:' || p.user_id || ':' || extract(epoch from p.lapsed_at)::bigint
                      and o.sent_at is not null and o.sent_at <= now() - make_interval(days => min_notice))
       and private.has_content(g.id)
     for update of p
  loop
    perform private.purge_namespace_content(r.ns);
    update private.user_plans set purged_at = now() where user_id = r.user_id;
    n := n + 1;
  end loop;
  return n;
end $$;


--
-- Name: rate_limit_hit(text, integer, integer, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.rate_limit_hit(p_bucket text, p_limit integer, p_window_seconds integer DEFAULT 60, p_cost integer DEFAULT 1) RETURNS jsonb
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select private.rate_hit(left(p_bucket, 200), p_limit, p_window_seconds, p_cost)
$$;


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
-- Name: redeem_beta_code(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.redeem_beta_code(p_code text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare uid uuid := auth.uid(); c private.beta_codes; gid uuid; old text;
begin
  if uid is null then raise exception 'sign in first'; end if;
  if exists (select 1 from private.beta_redemptions where user_id = uid) then
    raise exception 'you have already redeemed a beta code';
  end if;
  select * into c from private.beta_codes where code_hash = private.beta_code_hash(p_code) for update;
  if not found or c.revoked_at is not null or (c.expires_at is not null and c.expires_at <= now()) or c.uses >= 1 then
    raise exception 'this code is not valid';
  end if;
  select id into gid from public.namespaces where owner_user_id = uid and kind = 'private' and scope_namespace_id is null;
  if gid is null then raise exception 'no personal namespace'; end if;
  old := private.user_plan(uid);
  if c.plan = 'personal' and old <> 'none' then raise exception 'your account is already on the % plan', old; end if;
  perform private.raise_user_plan(uid, c.plan);
  update private.beta_codes set uses = 1 where id = c.id;
  insert into private.beta_redemptions (user_id, code_id, namespace_id, plan, old_plan) values (uid, c.id, gid, c.plan, old);
  return jsonb_build_object('plan', c.plan, 'namespace_id', gid);
end $$;


--
-- Name: relink_namespace(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.relink_namespace(p_namespace uuid) RETURNS integer
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare ids text[];
begin
  if not private.can_write(p_namespace) and not private.is_trusted() then raise exception 'not allowed'; end if;
  select array_agg(id) into ids from public.entry where namespace_id = p_namespace;
  perform private.sync_mentions(p_namespace, ids);
  return (select count(*) from public.link where namespace_id = p_namespace and role = 'mention');
end $$;


--
-- Name: remove_member(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.remove_member(p_namespace uuid, p_user uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare gr public.namespaces; caller text := private.member_role(p_namespace); target text;
begin
  select * into gr from public.namespaces where id = p_namespace;
  select role into target from public.namespace_members where namespace_id = p_namespace and user_id = p_user;
  if coalesce(caller, 'none') not in ('owner', 'admin') then raise exception 'only an owner or admin can remove members'; end if;
  if target is null then raise exception 'not a member'; end if;
  if p_user = auth.uid() then raise exception 'use leave_namespace to leave'; end if;
  if gr.owner_user_id = p_user then raise exception 'the namespace owner cannot be removed'; end if;
  if caller = 'admin' and target in ('owner', 'admin') then raise exception 'an admin cannot remove an owner or admin'; end if;
  delete from public.namespace_members where namespace_id = p_namespace and user_id = p_user;
  update public.entry set deleted = true where namespace_id = p_namespace and private_to = p_user and not deleted;
end $$;


--
-- Name: request_beta_access(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.request_beta_access(p_email text, p_note text DEFAULT ''::text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare e text := lower(trim(coalesce(p_email, '')));
begin
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(e) > 254 then raise exception 'enter a valid email address'; end if;
  if length(coalesce(p_note, '')) > 1000 then raise exception 'keep the note under 1000 characters'; end if;
  if not exists (select 1 from private.beta_requests where email = e)
     and (select count(*) from private.beta_requests where created_at > now() - interval '1 day')
         >= coalesce(private.int_setting('beta.requests_per_day'), 200) then
    raise exception 'too many requests today: try again tomorrow';
  end if;
  insert into private.beta_requests (email, note) values (e, left(trim(coalesce(p_note, '')), 1000))
  on conflict (email) do update set note = case when trim(excluded.note) = '' then private.beta_requests.note else excluded.note end;
end $_$;


--
-- Name: restore_namespace(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.restore_namespace(p_namespace uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update public.namespaces set state = 'active'
  where id = p_namespace and state in ('read_only', 'export_only', 'hidden') and scope_namespace_id is null;
  if not found then raise exception 'namespace not found or nothing to restore'; end if;
end $$;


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
-- Name: revoke_namespace_invite(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.revoke_namespace_invite(p_invite uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare g uuid;
begin
  select namespace_id into g from public.namespace_invites where id = p_invite;
  if g is null or coalesce(private.member_role(g), 'none') not in ('owner', 'admin') then
    raise exception 'not allowed';
  end if;
  update public.namespace_invites set revoked_at = now() where id = p_invite and accepted_at is null;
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
-- Name: set_member_role(uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_member_role(p_namespace uuid, p_user uuid, p_role text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare caller text := private.member_role(p_namespace); target text;
begin
  select role into target from public.namespace_members where namespace_id = p_namespace and user_id = p_user;
  if p_role not in ('owner', 'admin', 'member', 'read_only') then raise exception 'unknown role'; end if;
  if target is null then raise exception 'not a member'; end if;
  if caller = 'owner' then
    if target = 'owner' and p_role <> 'owner'
       and not exists (select 1 from public.namespace_members where namespace_id = p_namespace and role = 'owner' and user_id <> p_user) then
      raise exception 'there must be at least one owner';
    end if;
  elsif caller = 'admin' then
    if target in ('owner', 'admin') or p_role in ('owner', 'admin') then
      raise exception 'an admin can only move members between member and read_only';
    end if;
  else
    raise exception 'only an owner or admin can change roles';
  end if;
  update public.namespace_members set role = p_role where namespace_id = p_namespace and user_id = p_user;
end $$;


--
-- Name: set_namespace_plan(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_namespace_plan(p_namespace uuid, p_plan text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare o uuid;
begin
  select owner_user_id into o from public.namespaces where id = p_namespace;
  if o is null then raise exception 'namespace not found'; end if;
  perform private.set_user_plan(o, p_plan);
end $$;


--
-- Name: submit_feedback(integer, text, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.submit_feedback(p_rating integer, p_would_pay text, p_price_note text, p_message text, p_page text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'sign in first'; end if;
  if (select count(*) from private.feedback where user_id = uid and at > now() - interval '1 day')
       >= coalesce(private.int_setting('feedback.per_day'), 20) then
    raise exception 'too much feedback for one day: try again tomorrow';
  end if;
  insert into private.feedback (user_id, rating, would_pay, price_note, message, page)
  values (uid, p_rating, nullif(p_would_pay, ''), coalesce(p_price_note, ''), coalesce(p_message, ''), coalesce(p_page, ''));
end $$;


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
-- Name: usage_record(uuid, integer, bigint); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.usage_record(p_user uuid, p_ms integer, p_bytes bigint) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  insert into private.usage_daily as u (user_id, day, invocations, ms, response_bytes)
  values (p_user, (now() at time zone 'utc')::date, 1, greatest(p_ms, 0), greatest(p_bytes, 0))
  on conflict (user_id, day) do update set
    invocations = u.invocations + 1, ms = u.ms + excluded.ms,
    response_bytes = u.response_bytes + excluded.response_bytes
$$;


--
-- Name: admin_actions; Type: TABLE; Schema: private; Owner: -
--

CREATE TABLE private.admin_actions (
    id bigint NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    actor uuid NOT NULL,
    action text NOT NULL,
    target uuid,
    old_value jsonb,
    new_value jsonb,
    reason text NOT NULL,
    CONSTRAINT admin_actions_reason_check CHECK ((length(TRIM(BOTH FROM reason)) > 0))
);


--
-- Name: admin_actions_id_seq; Type: SEQUENCE; Schema: private; Owner: -
--

CREATE SEQUENCE private.admin_actions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: admin_actions_id_seq; Type: SEQUENCE OWNED BY; Schema: private; Owner: -
--

ALTER SEQUENCE private.admin_actions_id_seq OWNED BY private.admin_actions.id;


--
-- Name: beta_codes; Type: TABLE; Schema: private; Owner: -
--

CREATE TABLE private.beta_codes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    code_hash text NOT NULL,
    plan text DEFAULT 'personal'::text NOT NULL,
    uses integer DEFAULT 0 NOT NULL,
    expires_at timestamp with time zone,
    note text DEFAULT ''::text NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    revoked_at timestamp with time zone,
    CONSTRAINT beta_codes_plan_check CHECK ((plan = ANY (ARRAY['personal'::text, 'family'::text, 'team'::text]))),
    CONSTRAINT beta_codes_single_use CHECK ((uses <= 1)),
    CONSTRAINT beta_codes_uses_check CHECK ((uses >= 0))
);


--
-- Name: beta_redemptions; Type: TABLE; Schema: private; Owner: -
--

CREATE TABLE private.beta_redemptions (
    user_id uuid NOT NULL,
    code_id uuid NOT NULL,
    namespace_id uuid NOT NULL,
    plan text NOT NULL,
    old_plan text NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: beta_requests; Type: TABLE; Schema: private; Owner: -
--

CREATE TABLE private.beta_requests (
    id bigint NOT NULL,
    email text NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    handled_at timestamp with time zone,
    handled_by uuid,
    CONSTRAINT beta_requests_email_check CHECK (((email = lower(email)) AND (length(email) <= 254) AND (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'::text))),
    CONSTRAINT beta_requests_note_check CHECK ((length(note) <= 1000))
);


--
-- Name: beta_requests_id_seq; Type: SEQUENCE; Schema: private; Owner: -
--

CREATE SEQUENCE private.beta_requests_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: beta_requests_id_seq; Type: SEQUENCE OWNED BY; Schema: private; Owner: -
--

ALTER SEQUENCE private.beta_requests_id_seq OWNED BY private.beta_requests.id;


--
-- Name: billing_customers; Type: TABLE; Schema: private; Owner: -
--

CREATE TABLE private.billing_customers (
    user_id uuid NOT NULL,
    stripe_customer_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: billing_subscriptions; Type: TABLE; Schema: private; Owner: -
--

CREATE TABLE private.billing_subscriptions (
    stripe_subscription_id text NOT NULL,
    user_id uuid,
    stripe_customer_id text,
    plan text NOT NULL,
    status text NOT NULL,
    current_period_end timestamp with time zone,
    cancel_at_period_end boolean DEFAULT false NOT NULL,
    namespace_id uuid,
    event_created bigint DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    trial_end timestamp with time zone,
    gifted boolean DEFAULT false NOT NULL,
    no_card boolean DEFAULT false NOT NULL,
    CONSTRAINT billing_subscriptions_plan_check CHECK ((plan = ANY (ARRAY['personal'::text, 'family'::text, 'team'::text])))
);


--
-- Name: email_outbox; Type: TABLE; Schema: private; Owner: -
--

CREATE TABLE private.email_outbox (
    id bigint NOT NULL,
    user_id uuid,
    kind text NOT NULL,
    dedupe_key text NOT NULL,
    subscription_id text,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    send_after timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    claimed_at timestamp with time zone,
    sent_at timestamp with time zone,
    provider_id text,
    skipped text,
    last_error text,
    to_email text,
    CONSTRAINT email_outbox_kind_check CHECK ((kind = ANY (ARRAY['sub_started'::text, 'sub_extended'::text, 'sub_canceling'::text, 'sub_resumed'::text, 'sub_plan_changed'::text, 'sub_ended'::text, 'trial_ending'::text, 'sub_ending_soon'::text, 'ns_stage'::text, 'ns_ending_soon'::text, 'personal_purge_warning'::text, 'ns_invite'::text]))),
    CONSTRAINT email_outbox_recipient CHECK (((user_id IS NOT NULL) OR (to_email IS NOT NULL)))
);


--
-- Name: email_outbox_id_seq; Type: SEQUENCE; Schema: private; Owner: -
--

CREATE SEQUENCE private.email_outbox_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: email_outbox_id_seq; Type: SEQUENCE OWNED BY; Schema: private; Owner: -
--

ALTER SEQUENCE private.email_outbox_id_seq OWNED BY private.email_outbox.id;


--
-- Name: feedback; Type: TABLE; Schema: private; Owner: -
--

CREATE TABLE private.feedback (
    id bigint NOT NULL,
    user_id uuid,
    at timestamp with time zone DEFAULT now() NOT NULL,
    rating smallint,
    would_pay text,
    price_note text DEFAULT ''::text NOT NULL,
    message text DEFAULT ''::text NOT NULL,
    page text DEFAULT ''::text NOT NULL,
    CONSTRAINT feedback_check CHECK (((rating IS NOT NULL) OR (would_pay IS NOT NULL) OR (length(TRIM(BOTH FROM message)) > 0))),
    CONSTRAINT feedback_message_check CHECK ((length(message) <= 4000)),
    CONSTRAINT feedback_page_check CHECK ((length(page) <= 200)),
    CONSTRAINT feedback_price_note_check CHECK ((length(price_note) <= 200)),
    CONSTRAINT feedback_rating_check CHECK (((rating >= 1) AND (rating <= 5))),
    CONSTRAINT feedback_would_pay_check CHECK ((would_pay = ANY (ARRAY['yes'::text, 'maybe'::text, 'no'::text])))
);


--
-- Name: feedback_id_seq; Type: SEQUENCE; Schema: private; Owner: -
--

CREATE SEQUENCE private.feedback_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: feedback_id_seq; Type: SEQUENCE OWNED BY; Schema: private; Owner: -
--

ALTER SEQUENCE private.feedback_id_seq OWNED BY private.feedback.id;


--
-- Name: lifecycle_notices; Type: TABLE; Schema: private; Owner: -
--

CREATE TABLE private.lifecycle_notices (
    id bigint NOT NULL,
    namespace_id uuid NOT NULL,
    state text NOT NULL,
    kind text NOT NULL,
    state_since timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    sent_at timestamp with time zone,
    CONSTRAINT lifecycle_notices_kind_check CHECK ((kind = ANY (ARRAY['stage_started'::text, 'ending_soon'::text])))
);


--
-- Name: lifecycle_notices_id_seq; Type: SEQUENCE; Schema: private; Owner: -
--

CREATE SEQUENCE private.lifecycle_notices_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: lifecycle_notices_id_seq; Type: SEQUENCE OWNED BY; Schema: private; Owner: -
--

ALTER SEQUENCE private.lifecycle_notices_id_seq OWNED BY private.lifecycle_notices.id;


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
-- Name: picture_jobs; Type: TABLE; Schema: private; Owner: -
--

CREATE TABLE private.picture_jobs (
    id bigint NOT NULL,
    from_path text NOT NULL,
    to_path text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: picture_jobs_id_seq; Type: SEQUENCE; Schema: private; Owner: -
--

CREATE SEQUENCE private.picture_jobs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: picture_jobs_id_seq; Type: SEQUENCE OWNED BY; Schema: private; Owner: -
--

ALTER SEQUENCE private.picture_jobs_id_seq OWNED BY private.picture_jobs.id;


--
-- Name: plan_grants; Type: TABLE; Schema: private; Owner: -
--

CREATE TABLE private.plan_grants (
    user_id uuid NOT NULL,
    plan text NOT NULL,
    reason text NOT NULL,
    granted_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT plan_grants_plan_check CHECK ((plan = ANY (ARRAY['personal'::text, 'family'::text, 'team'::text]))),
    CONSTRAINT plan_grants_reason_check CHECK ((length(TRIM(BOTH FROM reason)) > 0))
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
-- Name: platform_admins; Type: TABLE; Schema: private; Owner: -
--

CREATE TABLE private.platform_admins (
    user_id uuid NOT NULL,
    note text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: rate_counter; Type: TABLE; Schema: private; Owner: -
--

CREATE UNLOGGED TABLE private.rate_counter (
    bucket text NOT NULL,
    window_start timestamp with time zone NOT NULL,
    hits integer DEFAULT 0 NOT NULL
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
-- Name: stripe_events; Type: TABLE; Schema: private; Owner: -
--

CREATE TABLE private.stripe_events (
    id text NOT NULL,
    type text NOT NULL,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    stripe_subscription_id text,
    result text
);


--
-- Name: usage_daily; Type: TABLE; Schema: private; Owner: -
--

CREATE TABLE private.usage_daily (
    user_id uuid NOT NULL,
    day date NOT NULL,
    invocations integer DEFAULT 0 NOT NULL,
    ms bigint DEFAULT 0 NOT NULL,
    response_bytes bigint DEFAULT 0 NOT NULL
);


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
-- Name: namespace_invites; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.namespace_invites (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    namespace_id uuid NOT NULL,
    code_hash text NOT NULL,
    role text DEFAULT 'member'::text NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    accepted_by uuid,
    accepted_at timestamp with time zone,
    revoked_at timestamp with time zone,
    CONSTRAINT namespace_invites_role_check CHECK ((role = ANY (ARRAY['admin'::text, 'member'::text, 'read_only'::text])))
);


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
-- Name: admin_actions id; Type: DEFAULT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.admin_actions ALTER COLUMN id SET DEFAULT nextval('private.admin_actions_id_seq'::regclass);


--
-- Name: beta_requests id; Type: DEFAULT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.beta_requests ALTER COLUMN id SET DEFAULT nextval('private.beta_requests_id_seq'::regclass);


--
-- Name: email_outbox id; Type: DEFAULT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.email_outbox ALTER COLUMN id SET DEFAULT nextval('private.email_outbox_id_seq'::regclass);


--
-- Name: feedback id; Type: DEFAULT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.feedback ALTER COLUMN id SET DEFAULT nextval('private.feedback_id_seq'::regclass);


--
-- Name: lifecycle_notices id; Type: DEFAULT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.lifecycle_notices ALTER COLUMN id SET DEFAULT nextval('private.lifecycle_notices_id_seq'::regclass);


--
-- Name: picture_jobs id; Type: DEFAULT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.picture_jobs ALTER COLUMN id SET DEFAULT nextval('private.picture_jobs_id_seq'::regclass);


--
-- Name: settings_history id; Type: DEFAULT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.settings_history ALTER COLUMN id SET DEFAULT nextval('private.settings_history_id_seq'::regclass);


--
-- Name: history id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.history ALTER COLUMN id SET DEFAULT nextval('public.history_id_seq'::regclass);


--
-- Name: admin_actions admin_actions_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.admin_actions
    ADD CONSTRAINT admin_actions_pkey PRIMARY KEY (id);


--
-- Name: beta_codes beta_codes_code_hash_key; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.beta_codes
    ADD CONSTRAINT beta_codes_code_hash_key UNIQUE (code_hash);


--
-- Name: beta_codes beta_codes_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.beta_codes
    ADD CONSTRAINT beta_codes_pkey PRIMARY KEY (id);


--
-- Name: beta_redemptions beta_redemptions_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.beta_redemptions
    ADD CONSTRAINT beta_redemptions_pkey PRIMARY KEY (user_id);


--
-- Name: beta_requests beta_requests_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.beta_requests
    ADD CONSTRAINT beta_requests_pkey PRIMARY KEY (id);


--
-- Name: billing_customers billing_customers_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.billing_customers
    ADD CONSTRAINT billing_customers_pkey PRIMARY KEY (user_id);


--
-- Name: billing_customers billing_customers_stripe_customer_id_key; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.billing_customers
    ADD CONSTRAINT billing_customers_stripe_customer_id_key UNIQUE (stripe_customer_id);


--
-- Name: billing_subscriptions billing_subscriptions_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.billing_subscriptions
    ADD CONSTRAINT billing_subscriptions_pkey PRIMARY KEY (stripe_subscription_id);


--
-- Name: blog_post blog_post_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.blog_post
    ADD CONSTRAINT blog_post_pkey PRIMARY KEY (id);


--
-- Name: blog_post blog_post_slug_key; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.blog_post
    ADD CONSTRAINT blog_post_slug_key UNIQUE (slug);


--
-- Name: email_outbox email_outbox_dedupe_key_key; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.email_outbox
    ADD CONSTRAINT email_outbox_dedupe_key_key UNIQUE (dedupe_key);


--
-- Name: email_outbox email_outbox_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.email_outbox
    ADD CONSTRAINT email_outbox_pkey PRIMARY KEY (id);


--
-- Name: feedback feedback_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.feedback
    ADD CONSTRAINT feedback_pkey PRIMARY KEY (id);


--
-- Name: lifecycle_notices lifecycle_notices_namespace_id_state_state_since_kind_key; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.lifecycle_notices
    ADD CONSTRAINT lifecycle_notices_namespace_id_state_state_since_kind_key UNIQUE (namespace_id, state, state_since, kind);


--
-- Name: lifecycle_notices lifecycle_notices_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.lifecycle_notices
    ADD CONSTRAINT lifecycle_notices_pkey PRIMARY KEY (id);


--
-- Name: namespace_overrides namespace_overrides_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.namespace_overrides
    ADD CONSTRAINT namespace_overrides_pkey PRIMARY KEY (namespace_id, key);


--
-- Name: picture_jobs picture_jobs_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.picture_jobs
    ADD CONSTRAINT picture_jobs_pkey PRIMARY KEY (id);


--
-- Name: picture_jobs picture_jobs_to_path_key; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.picture_jobs
    ADD CONSTRAINT picture_jobs_to_path_key UNIQUE (to_path);


--
-- Name: plan_grants plan_grants_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.plan_grants
    ADD CONSTRAINT plan_grants_pkey PRIMARY KEY (user_id);


--
-- Name: plan_settings plan_settings_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.plan_settings
    ADD CONSTRAINT plan_settings_pkey PRIMARY KEY (plan, key);


--
-- Name: platform_admins platform_admins_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.platform_admins
    ADD CONSTRAINT platform_admins_pkey PRIMARY KEY (user_id);


--
-- Name: rate_counter rate_counter_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.rate_counter
    ADD CONSTRAINT rate_counter_pkey PRIMARY KEY (bucket, window_start);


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
-- Name: stripe_events stripe_events_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.stripe_events
    ADD CONSTRAINT stripe_events_pkey PRIMARY KEY (id);


--
-- Name: usage_daily usage_daily_pkey; Type: CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.usage_daily
    ADD CONSTRAINT usage_daily_pkey PRIMARY KEY (user_id, day);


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
-- Name: namespace_invites namespace_invites_code_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.namespace_invites
    ADD CONSTRAINT namespace_invites_code_hash_key UNIQUE (code_hash);


--
-- Name: namespace_invites namespace_invites_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.namespace_invites
    ADD CONSTRAINT namespace_invites_pkey PRIMARY KEY (id);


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
-- Name: beta_requests_email_idx; Type: INDEX; Schema: private; Owner: -
--

CREATE UNIQUE INDEX beta_requests_email_idx ON private.beta_requests USING btree (email);


--
-- Name: billing_subscriptions_user_idx; Type: INDEX; Schema: private; Owner: -
--

CREATE INDEX billing_subscriptions_user_idx ON private.billing_subscriptions USING btree (user_id);


--
-- Name: email_outbox_due_idx; Type: INDEX; Schema: private; Owner: -
--

CREATE INDEX email_outbox_due_idx ON private.email_outbox USING btree (send_after) WHERE ((sent_at IS NULL) AND (skipped IS NULL));


--
-- Name: email_outbox_sub_idx; Type: INDEX; Schema: private; Owner: -
--

CREATE INDEX email_outbox_sub_idx ON private.email_outbox USING btree (subscription_id);


--
-- Name: feedback_user_idx; Type: INDEX; Schema: private; Owner: -
--

CREATE INDEX feedback_user_idx ON private.feedback USING btree (user_id, at);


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
-- Name: namespace_invites_namespace_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX namespace_invites_namespace_idx ON public.namespace_invites USING btree (namespace_id);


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
-- Name: billing_subscriptions billing_subscriptions_emails; Type: TRIGGER; Schema: private; Owner: -
--

CREATE TRIGGER billing_subscriptions_emails AFTER INSERT OR UPDATE ON private.billing_subscriptions FOR EACH ROW EXECUTE FUNCTION private.subscription_emails();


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
-- Name: platform_admins platform_admin_plan; Type: TRIGGER; Schema: private; Owner: -
--

CREATE TRIGGER platform_admin_plan AFTER INSERT OR DELETE ON private.platform_admins FOR EACH ROW EXECUTE FUNCTION private.tg_platform_admin_plan();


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
-- Name: namespace_invites namespace_invites_before_insert; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER namespace_invites_before_insert BEFORE INSERT ON public.namespace_invites FOR EACH ROW EXECUTE FUNCTION private.tg_invites_before_insert();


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
-- Name: beta_codes beta_codes_created_by_fkey; Type: FK CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.beta_codes
    ADD CONSTRAINT beta_codes_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;


--
-- Name: beta_redemptions beta_redemptions_code_id_fkey; Type: FK CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.beta_redemptions
    ADD CONSTRAINT beta_redemptions_code_id_fkey FOREIGN KEY (code_id) REFERENCES private.beta_codes(id);


--
-- Name: beta_redemptions beta_redemptions_namespace_id_fkey; Type: FK CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.beta_redemptions
    ADD CONSTRAINT beta_redemptions_namespace_id_fkey FOREIGN KEY (namespace_id) REFERENCES public.namespaces(id) ON DELETE CASCADE;


--
-- Name: beta_redemptions beta_redemptions_user_id_fkey; Type: FK CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.beta_redemptions
    ADD CONSTRAINT beta_redemptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: beta_requests beta_requests_handled_by_fkey; Type: FK CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.beta_requests
    ADD CONSTRAINT beta_requests_handled_by_fkey FOREIGN KEY (handled_by) REFERENCES auth.users(id) ON DELETE SET NULL;


--
-- Name: billing_customers billing_customers_user_id_fkey; Type: FK CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.billing_customers
    ADD CONSTRAINT billing_customers_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: billing_subscriptions billing_subscriptions_namespace_id_fkey; Type: FK CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.billing_subscriptions
    ADD CONSTRAINT billing_subscriptions_namespace_id_fkey FOREIGN KEY (namespace_id) REFERENCES public.namespaces(id) ON DELETE SET NULL;


--
-- Name: billing_subscriptions billing_subscriptions_user_id_fkey; Type: FK CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.billing_subscriptions
    ADD CONSTRAINT billing_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;


--
-- Name: email_outbox email_outbox_user_id_fkey; Type: FK CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.email_outbox
    ADD CONSTRAINT email_outbox_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: feedback feedback_user_id_fkey; Type: FK CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.feedback
    ADD CONSTRAINT feedback_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;


--
-- Name: lifecycle_notices lifecycle_notices_namespace_id_fkey; Type: FK CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.lifecycle_notices
    ADD CONSTRAINT lifecycle_notices_namespace_id_fkey FOREIGN KEY (namespace_id) REFERENCES public.namespaces(id) ON DELETE CASCADE;


--
-- Name: namespace_overrides namespace_overrides_namespace_id_fkey; Type: FK CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.namespace_overrides
    ADD CONSTRAINT namespace_overrides_namespace_id_fkey FOREIGN KEY (namespace_id) REFERENCES public.namespaces(id) ON DELETE CASCADE;


--
-- Name: plan_grants plan_grants_user_id_fkey; Type: FK CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.plan_grants
    ADD CONSTRAINT plan_grants_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: platform_admins platform_admins_user_id_fkey; Type: FK CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.platform_admins
    ADD CONSTRAINT platform_admins_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: usage_daily usage_daily_user_id_fkey; Type: FK CONSTRAINT; Schema: private; Owner: -
--

ALTER TABLE ONLY private.usage_daily
    ADD CONSTRAINT usage_daily_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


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
-- Name: namespace_invites namespace_invites_accepted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.namespace_invites
    ADD CONSTRAINT namespace_invites_accepted_by_fkey FOREIGN KEY (accepted_by) REFERENCES auth.users(id) ON DELETE SET NULL;


--
-- Name: namespace_invites namespace_invites_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.namespace_invites
    ADD CONSTRAINT namespace_invites_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;


--
-- Name: namespace_invites namespace_invites_namespace_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.namespace_invites
    ADD CONSTRAINT namespace_invites_namespace_id_fkey FOREIGN KEY (namespace_id) REFERENCES public.namespaces(id) ON DELETE CASCADE;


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
-- Name: admin_actions; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.admin_actions ENABLE ROW LEVEL SECURITY;

--
-- Name: beta_codes; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.beta_codes ENABLE ROW LEVEL SECURITY;

--
-- Name: beta_redemptions; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.beta_redemptions ENABLE ROW LEVEL SECURITY;

--
-- Name: beta_requests; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.beta_requests ENABLE ROW LEVEL SECURITY;

--
-- Name: billing_customers; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.billing_customers ENABLE ROW LEVEL SECURITY;

--
-- Name: billing_subscriptions; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.billing_subscriptions ENABLE ROW LEVEL SECURITY;

--
-- Name: blog_post; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.blog_post ENABLE ROW LEVEL SECURITY;

--
-- Name: email_outbox; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.email_outbox ENABLE ROW LEVEL SECURITY;

--
-- Name: feedback; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.feedback ENABLE ROW LEVEL SECURITY;

--
-- Name: lifecycle_notices; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.lifecycle_notices ENABLE ROW LEVEL SECURITY;

--
-- Name: namespace_overrides; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.namespace_overrides ENABLE ROW LEVEL SECURITY;

--
-- Name: picture_jobs; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.picture_jobs ENABLE ROW LEVEL SECURITY;

--
-- Name: plan_grants; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.plan_grants ENABLE ROW LEVEL SECURITY;

--
-- Name: plan_settings; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.plan_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: platform_admins; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.platform_admins ENABLE ROW LEVEL SECURITY;

--
-- Name: rate_counter; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.rate_counter ENABLE ROW LEVEL SECURITY;

--
-- Name: settings; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.settings ENABLE ROW LEVEL SECURITY;

--
-- Name: settings_history; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.settings_history ENABLE ROW LEVEL SECURITY;

--
-- Name: stripe_events; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.stripe_events ENABLE ROW LEVEL SECURITY;

--
-- Name: usage_daily; Type: ROW SECURITY; Schema: private; Owner: -
--

ALTER TABLE private.usage_daily ENABLE ROW LEVEL SECURITY;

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
-- Name: namespace_invites invites_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY invites_select ON public.namespace_invites FOR SELECT TO authenticated USING (((private.member_role(namespace_id) = ANY (ARRAY['owner'::text, 'admin'::text])) AND (private.namespace_state(namespace_id) = ANY (ARRAY['active'::text, 'read_only'::text]))));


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
-- Name: namespace_invites; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.namespace_invites ENABLE ROW LEVEL SECURITY;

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
-- Name: FUNCTION beta_code_hash(p_code text); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.beta_code_hash(p_code text) FROM PUBLIC;


--
-- Name: FUNCTION billing_note(p_event text, p_sub text, p_result text); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.billing_note(p_event text, p_sub text, p_result text) FROM PUBLIC;


--
-- Name: FUNCTION blog_json(p private.blog_post); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.blog_json(p private.blog_post) FROM PUBLIC;


--
-- Name: FUNCTION blog_log(p_action text, p_post private.blog_post, p_old jsonb); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.blog_log(p_action text, p_post private.blog_post, p_old jsonb) FROM PUBLIC;


--
-- Name: FUNCTION email_kick(); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.email_kick() FROM PUBLIC;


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
-- Name: FUNCTION is_platform_admin(); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.is_platform_admin() FROM PUBLIC;


--
-- Name: FUNCTION lifecycle_next(p_state text, p_since timestamp with time zone); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.lifecycle_next(p_state text, p_since timestamp with time zone) FROM PUBLIC;


--
-- Name: FUNCTION namespace_usage(g uuid); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.namespace_usage(g uuid) FROM PUBLIC;


--
-- Name: FUNCTION on_user_confirmed(); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.on_user_confirmed() FROM PUBLIC;


--
-- Name: FUNCTION personal_purge_on(); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.personal_purge_on() FROM PUBLIC;


--
-- Name: FUNCTION pictures_kick(p_sweep boolean); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.pictures_kick(p_sweep boolean) FROM PUBLIC;


--
-- Name: FUNCTION plan_floor(u uuid); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.plan_floor(u uuid) FROM PUBLIC;


--
-- Name: FUNCTION queue_email(p_user uuid, p_kind text, p_key text, p_sub text, p_data jsonb, p_after timestamp with time zone); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.queue_email(p_user uuid, p_kind text, p_key text, p_sub text, p_data jsonb, p_after timestamp with time zone) FROM PUBLIC;


--
-- Name: FUNCTION queue_personal_purge_warnings(); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.queue_personal_purge_warnings() FROM PUBLIC;


--
-- Name: FUNCTION recompute_user_plan(u uuid); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.recompute_user_plan(u uuid) FROM PUBLIC;


--
-- Name: FUNCTION request_auto_trial(p_user uuid); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.request_auto_trial(p_user uuid) FROM PUBLIC;


--
-- Name: FUNCTION require_admin(); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.require_admin() FROM PUBLIC;


--
-- Name: FUNCTION require_reason(p_reason text); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.require_reason(p_reason text) FROM PUBLIC;


--
-- Name: FUNCTION subscription_emails(); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.subscription_emails() FROM PUBLIC;


--
-- Name: FUNCTION tg_entry_embed_enqueue(); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.tg_entry_embed_enqueue() FROM PUBLIC;


--
-- Name: FUNCTION tg_namespace_plan_embed(); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.tg_namespace_plan_embed() FROM PUBLIC;


--
-- Name: FUNCTION tg_platform_admin_plan(); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.tg_platform_admin_plan() FROM PUBLIC;


--
-- Name: FUNCTION tg_user_plan_lapse(); Type: ACL; Schema: private; Owner: -
--

REVOKE ALL ON FUNCTION private.tg_user_plan_lapse() FROM PUBLIC;


--
-- Name: FUNCTION accept_namespace_invite(p_code text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.accept_namespace_invite(p_code text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.accept_namespace_invite(p_code text) TO service_role;
GRANT ALL ON FUNCTION public.accept_namespace_invite(p_code text) TO authenticated;


--
-- Name: FUNCTION account_delete_plan(p_user uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.account_delete_plan(p_user uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.account_delete_plan(p_user uuid) TO service_role;


--
-- Name: FUNCTION admin_beta_metrics(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_beta_metrics() FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_beta_metrics() TO authenticated;
GRANT ALL ON FUNCTION public.admin_beta_metrics() TO service_role;


--
-- Name: FUNCTION admin_billing(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_billing() FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_billing() TO service_role;
GRANT ALL ON FUNCTION public.admin_billing() TO authenticated;


--
-- Name: FUNCTION admin_blog_delete(p_slug text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_blog_delete(p_slug text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_blog_delete(p_slug text) TO authenticated;
GRANT ALL ON FUNCTION public.admin_blog_delete(p_slug text) TO service_role;


--
-- Name: FUNCTION admin_blog_get(p_slug text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_blog_get(p_slug text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_blog_get(p_slug text) TO authenticated;
GRANT ALL ON FUNCTION public.admin_blog_get(p_slug text) TO service_role;


--
-- Name: FUNCTION admin_blog_list(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_blog_list() FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_blog_list() TO authenticated;
GRANT ALL ON FUNCTION public.admin_blog_list() TO service_role;


--
-- Name: FUNCTION admin_blog_publish(p_slug text, p_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_blog_publish(p_slug text, p_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_blog_publish(p_slug text, p_at timestamp with time zone) TO authenticated;
GRANT ALL ON FUNCTION public.admin_blog_publish(p_slug text, p_at timestamp with time zone) TO service_role;


--
-- Name: FUNCTION admin_blog_save(p_slug text, p_fields jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_blog_save(p_slug text, p_fields jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_blog_save(p_slug text, p_fields jsonb) TO authenticated;
GRANT ALL ON FUNCTION public.admin_blog_save(p_slug text, p_fields jsonb) TO service_role;


--
-- Name: FUNCTION admin_blog_unpublish(p_slug text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_blog_unpublish(p_slug text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_blog_unpublish(p_slug text) TO authenticated;
GRANT ALL ON FUNCTION public.admin_blog_unpublish(p_slug text) TO service_role;


--
-- Name: FUNCTION admin_check(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_check() FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_check() TO authenticated;
GRANT ALL ON FUNCTION public.admin_check() TO service_role;


--
-- Name: FUNCTION admin_create_beta_code(p_note text, p_plan text, p_expires_days integer, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_create_beta_code(p_note text, p_plan text, p_expires_days integer, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_create_beta_code(p_note text, p_plan text, p_expires_days integer, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.admin_create_beta_code(p_note text, p_plan text, p_expires_days integer, p_reason text) TO service_role;


--
-- Name: FUNCTION admin_create_shared_namespace(p_user uuid, p_name text, p_plan text, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_create_shared_namespace(p_user uuid, p_name text, p_plan text, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_create_shared_namespace(p_user uuid, p_name text, p_plan text, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.admin_create_shared_namespace(p_user uuid, p_name text, p_plan text, p_reason text) TO service_role;


--
-- Name: FUNCTION admin_delete_user(p_user uuid, p_confirm_email text, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_delete_user(p_user uuid, p_confirm_email text, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_delete_user(p_user uuid, p_confirm_email text, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.admin_delete_user(p_user uuid, p_confirm_email text, p_reason text) TO service_role;


--
-- Name: FUNCTION admin_email_outbox(p_limit integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_email_outbox(p_limit integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_email_outbox(p_limit integer) TO service_role;
GRANT ALL ON FUNCTION public.admin_email_outbox(p_limit integer) TO authenticated;


--
-- Name: FUNCTION admin_grant_plan(p_user uuid, p_plan text, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_grant_plan(p_user uuid, p_plan text, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_grant_plan(p_user uuid, p_plan text, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.admin_grant_plan(p_user uuid, p_plan text, p_reason text) TO service_role;


--
-- Name: FUNCTION admin_list_beta_codes(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_list_beta_codes() FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_list_beta_codes() TO authenticated;
GRANT ALL ON FUNCTION public.admin_list_beta_codes() TO service_role;


--
-- Name: FUNCTION admin_list_beta_requests(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_list_beta_requests() FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_list_beta_requests() TO service_role;
GRANT ALL ON FUNCTION public.admin_list_beta_requests() TO authenticated;


--
-- Name: FUNCTION admin_list_feedback(p_limit integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_list_feedback(p_limit integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_list_feedback(p_limit integer) TO authenticated;
GRANT ALL ON FUNCTION public.admin_list_feedback(p_limit integer) TO service_role;


--
-- Name: FUNCTION admin_list_users(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_list_users() FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_list_users() TO authenticated;
GRANT ALL ON FUNCTION public.admin_list_users() TO service_role;


--
-- Name: FUNCTION admin_overview(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_overview() FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_overview() TO authenticated;
GRANT ALL ON FUNCTION public.admin_overview() TO service_role;


--
-- Name: FUNCTION admin_recent_actions(p_limit integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_recent_actions(p_limit integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_recent_actions(p_limit integer) TO authenticated;
GRANT ALL ON FUNCTION public.admin_recent_actions(p_limit integer) TO service_role;


--
-- Name: FUNCTION admin_revoke_beta_code(p_code uuid, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_revoke_beta_code(p_code uuid, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_revoke_beta_code(p_code uuid, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.admin_revoke_beta_code(p_code uuid, p_reason text) TO service_role;


--
-- Name: FUNCTION admin_revoke_plan(p_user uuid, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_revoke_plan(p_user uuid, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_revoke_plan(p_user uuid, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.admin_revoke_plan(p_user uuid, p_reason text) TO service_role;


--
-- Name: FUNCTION admin_set_beta_request_handled(p_id bigint, p_handled boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_set_beta_request_handled(p_id bigint, p_handled boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_set_beta_request_handled(p_id bigint, p_handled boolean) TO service_role;
GRANT ALL ON FUNCTION public.admin_set_beta_request_handled(p_id bigint, p_handled boolean) TO authenticated;


--
-- Name: FUNCTION admin_set_user_locked(p_user uuid, p_locked boolean, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_set_user_locked(p_user uuid, p_locked boolean, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_set_user_locked(p_user uuid, p_locked boolean, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.admin_set_user_locked(p_user uuid, p_locked boolean, p_reason text) TO service_role;


--
-- Name: FUNCTION admin_user_costs(p_month date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_user_costs(p_month date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_user_costs(p_month date) TO authenticated;
GRANT ALL ON FUNCTION public.admin_user_costs(p_month date) TO service_role;


--
-- Name: FUNCTION advance_lifecycle(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.advance_lifecycle() FROM PUBLIC;
GRANT ALL ON FUNCTION public.advance_lifecycle() TO service_role;


--
-- Name: FUNCTION backlinks(p_namespace uuid, p_id text, p_limit integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.backlinks(p_namespace uuid, p_id text, p_limit integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.backlinks(p_namespace uuid, p_id text, p_limit integer) TO authenticated;
GRANT ALL ON FUNCTION public.backlinks(p_namespace uuid, p_id text, p_limit integer) TO service_role;


--
-- Name: FUNCTION billing_admin_log(p_actor uuid, p_action text, p_target uuid, p_old jsonb, p_new jsonb, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.billing_admin_log(p_actor uuid, p_action text, p_target uuid, p_old jsonb, p_new jsonb, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.billing_admin_log(p_actor uuid, p_action text, p_target uuid, p_old jsonb, p_new jsonb, p_reason text) TO service_role;


--
-- Name: FUNCTION billing_admin_state(p_user uuid, p_sub text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.billing_admin_state(p_user uuid, p_sub text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.billing_admin_state(p_user uuid, p_sub text) TO service_role;


--
-- Name: FUNCTION billing_apply(p_event_id text, p_event_type text, p_event_created bigint, p_user uuid, p_customer text, p_sub text, p_plan text, p_status text, p_period_end timestamp with time zone, p_cancel boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.billing_apply(p_event_id text, p_event_type text, p_event_created bigint, p_user uuid, p_customer text, p_sub text, p_plan text, p_status text, p_period_end timestamp with time zone, p_cancel boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.billing_apply(p_event_id text, p_event_type text, p_event_created bigint, p_user uuid, p_customer text, p_sub text, p_plan text, p_status text, p_period_end timestamp with time zone, p_cancel boolean) TO service_role;


--
-- Name: FUNCTION billing_card_added(p_customer text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.billing_card_added(p_customer text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.billing_card_added(p_customer text) TO service_role;


--
-- Name: FUNCTION billing_config(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.billing_config() FROM PUBLIC;
GRANT ALL ON FUNCTION public.billing_config() TO service_role;


--
-- Name: FUNCTION billing_delete_row(p_actor uuid, p_sub text, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.billing_delete_row(p_actor uuid, p_sub text, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.billing_delete_row(p_actor uuid, p_sub text, p_reason text) TO service_role;


--
-- Name: FUNCTION billing_record_trial(p_sub text, p_trial_end timestamp with time zone, p_gifted boolean, p_no_card boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.billing_record_trial(p_sub text, p_trial_end timestamp with time zone, p_gifted boolean, p_no_card boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.billing_record_trial(p_sub text, p_trial_end timestamp with time zone, p_gifted boolean, p_no_card boolean) TO service_role;


--
-- Name: FUNCTION billing_save_customer(p_user uuid, p_customer text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.billing_save_customer(p_user uuid, p_customer text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.billing_save_customer(p_user uuid, p_customer text) TO service_role;


--
-- Name: FUNCTION billing_save_setting(p_key text, p_value jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.billing_save_setting(p_key text, p_value jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.billing_save_setting(p_key text, p_value jsonb) TO service_role;


--
-- Name: FUNCTION billing_user_state(p_user uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.billing_user_state(p_user uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.billing_user_state(p_user uuid) TO service_role;


--
-- Name: FUNCTION blog_post(p_slug text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.blog_post(p_slug text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.blog_post(p_slug text) TO authenticated;
GRANT ALL ON FUNCTION public.blog_post(p_slug text) TO service_role;
GRANT ALL ON FUNCTION public.blog_post(p_slug text) TO anon;


--
-- Name: FUNCTION blog_posts(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.blog_posts() FROM PUBLIC;
GRANT ALL ON FUNCTION public.blog_posts() TO authenticated;
GRANT ALL ON FUNCTION public.blog_posts() TO service_role;
GRANT ALL ON FUNCTION public.blog_posts() TO anon;


--
-- Name: FUNCTION create_namespace(p_name text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.create_namespace(p_name text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_namespace(p_name text) TO authenticated;
GRANT ALL ON FUNCTION public.create_namespace(p_name text) TO service_role;


--
-- Name: FUNCTION create_namespace_invite(p_namespace uuid, p_role text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.create_namespace_invite(p_namespace uuid, p_role text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_namespace_invite(p_namespace uuid, p_role text) TO service_role;
GRANT ALL ON FUNCTION public.create_namespace_invite(p_namespace uuid, p_role text) TO authenticated;


--
-- Name: FUNCTION create_shared_namespace(p_name text, p_plan text, p_billing_owner uuid, p_subscription_ref text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.create_shared_namespace(p_name text, p_plan text, p_billing_owner uuid, p_subscription_ref text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_shared_namespace(p_name text, p_plan text, p_billing_owner uuid, p_subscription_ref text) TO service_role;


--
-- Name: FUNCTION delete_namespace(p_namespace uuid, p_confirm_name text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.delete_namespace(p_namespace uuid, p_confirm_name text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.delete_namespace(p_namespace uuid, p_confirm_name text) TO authenticated;
GRANT ALL ON FUNCTION public.delete_namespace(p_namespace uuid, p_confirm_name text) TO service_role;


--
-- Name: FUNCTION email_claim(p_limit integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.email_claim(p_limit integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.email_claim(p_limit integer) TO service_role;


--
-- Name: FUNCTION email_done(p_id bigint, p_outcome text, p_note text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.email_done(p_id bigint, p_outcome text, p_note text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.email_done(p_id bigint, p_outcome text, p_note text) TO service_role;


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
-- Name: FUNCTION invite_by_email(p_namespace uuid, p_role text, p_email text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.invite_by_email(p_namespace uuid, p_role text, p_email text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.invite_by_email(p_namespace uuid, p_role text, p_email text) TO authenticated;
GRANT ALL ON FUNCTION public.invite_by_email(p_namespace uuid, p_role text, p_email text) TO service_role;


--
-- Name: FUNCTION lapse_namespace(p_namespace uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.lapse_namespace(p_namespace uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.lapse_namespace(p_namespace uuid) TO service_role;


--
-- Name: FUNCTION leave_namespace(p_namespace uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.leave_namespace(p_namespace uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.leave_namespace(p_namespace uuid) TO service_role;
GRANT ALL ON FUNCTION public.leave_namespace(p_namespace uuid) TO authenticated;


--
-- Name: FUNCTION list_notes(p_namespace uuid, p_kind text, p_status text[], p_tag text, p_assignee text, p_ready boolean, p_blocked boolean, p_limit integer, p_parent text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.list_notes(p_namespace uuid, p_kind text, p_status text[], p_tag text, p_assignee text, p_ready boolean, p_blocked boolean, p_limit integer, p_parent text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.list_notes(p_namespace uuid, p_kind text, p_status text[], p_tag text, p_assignee text, p_ready boolean, p_blocked boolean, p_limit integer, p_parent text) TO authenticated;
GRANT ALL ON FUNCTION public.list_notes(p_namespace uuid, p_kind text, p_status text[], p_tag text, p_assignee text, p_ready boolean, p_blocked boolean, p_limit integer, p_parent text) TO service_role;


--
-- Name: FUNCTION mcp_ip_failed(p_ip text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.mcp_ip_failed(p_ip text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.mcp_ip_failed(p_ip text) TO service_role;


--
-- Name: FUNCTION mcp_rate_check(p_user uuid, p_client text, p_namespace uuid, p_cost integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.mcp_rate_check(p_user uuid, p_client text, p_namespace uuid, p_cost integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.mcp_rate_check(p_user uuid, p_client text, p_namespace uuid, p_cost integer) TO service_role;


--
-- Name: FUNCTION move_entries_to_namespace(p_ids text[], p_from uuid, p_to uuid, p_with_children boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.move_entries_to_namespace(p_ids text[], p_from uuid, p_to uuid, p_with_children boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.move_entries_to_namespace(p_ids text[], p_from uuid, p_to uuid, p_with_children boolean) TO authenticated;
GRANT ALL ON FUNCTION public.move_entries_to_namespace(p_ids text[], p_from uuid, p_to uuid, p_with_children boolean) TO service_role;


--
-- Name: FUNCTION my_billing(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.my_billing() FROM PUBLIC;
GRANT ALL ON FUNCTION public.my_billing() TO service_role;
GRANT ALL ON FUNCTION public.my_billing() TO authenticated;


--
-- Name: FUNCTION my_namespace_allowance(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.my_namespace_allowance() FROM PUBLIC;
GRANT ALL ON FUNCTION public.my_namespace_allowance() TO authenticated;
GRANT ALL ON FUNCTION public.my_namespace_allowance() TO service_role;


--
-- Name: FUNCTION namespace_export_allowed(p_namespace uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.namespace_export_allowed(p_namespace uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.namespace_export_allowed(p_namespace uuid) TO service_role;
GRANT ALL ON FUNCTION public.namespace_export_allowed(p_namespace uuid) TO authenticated;


--
-- Name: FUNCTION namespace_limits(p_namespace uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.namespace_limits(p_namespace uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.namespace_limits(p_namespace uuid) TO service_role;
GRANT ALL ON FUNCTION public.namespace_limits(p_namespace uuid) TO authenticated;


--
-- Name: FUNCTION namespace_roster(p_namespace uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.namespace_roster(p_namespace uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.namespace_roster(p_namespace uuid) TO authenticated;
GRANT ALL ON FUNCTION public.namespace_roster(p_namespace uuid) TO service_role;


--
-- Name: FUNCTION picture_job_done(p_id bigint); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.picture_job_done(p_id bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION public.picture_job_done(p_id bigint) TO service_role;


--
-- Name: FUNCTION picture_job_failed(p_id bigint); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.picture_job_failed(p_id bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION public.picture_job_failed(p_id bigint) TO service_role;


--
-- Name: FUNCTION picture_jobs_claim(p_limit integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.picture_jobs_claim(p_limit integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.picture_jobs_claim(p_limit integer) TO service_role;


--
-- Name: FUNCTION picture_orphans(p_limit integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.picture_orphans(p_limit integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.picture_orphans(p_limit integer) TO service_role;


--
-- Name: FUNCTION public_plans(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.public_plans() FROM PUBLIC;
GRANT ALL ON FUNCTION public.public_plans() TO authenticated;
GRANT ALL ON FUNCTION public.public_plans() TO service_role;
GRANT ALL ON FUNCTION public.public_plans() TO anon;


--
-- Name: FUNCTION purge_account(p_user uuid, p_confirm_email text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.purge_account(p_user uuid, p_confirm_email text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.purge_account(p_user uuid, p_confirm_email text) TO service_role;


--
-- Name: FUNCTION purge_lapsed_personal(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.purge_lapsed_personal() FROM PUBLIC;
GRANT ALL ON FUNCTION public.purge_lapsed_personal() TO service_role;


--
-- Name: FUNCTION rate_limit_hit(p_bucket text, p_limit integer, p_window_seconds integer, p_cost integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.rate_limit_hit(p_bucket text, p_limit integer, p_window_seconds integer, p_cost integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.rate_limit_hit(p_bucket text, p_limit integer, p_window_seconds integer, p_cost integer) TO service_role;


--
-- Name: FUNCTION recent_changes(p_namespaces uuid[], p_limit integer, p_actor text, p_since timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.recent_changes(p_namespaces uuid[], p_limit integer, p_actor text, p_since timestamp with time zone) TO anon;
GRANT ALL ON FUNCTION public.recent_changes(p_namespaces uuid[], p_limit integer, p_actor text, p_since timestamp with time zone) TO authenticated;
GRANT ALL ON FUNCTION public.recent_changes(p_namespaces uuid[], p_limit integer, p_actor text, p_since timestamp with time zone) TO service_role;


--
-- Name: FUNCTION redeem_beta_code(p_code text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.redeem_beta_code(p_code text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.redeem_beta_code(p_code text) TO authenticated;
GRANT ALL ON FUNCTION public.redeem_beta_code(p_code text) TO service_role;


--
-- Name: FUNCTION relink_namespace(p_namespace uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.relink_namespace(p_namespace uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.relink_namespace(p_namespace uuid) TO authenticated;
GRANT ALL ON FUNCTION public.relink_namespace(p_namespace uuid) TO service_role;


--
-- Name: FUNCTION remove_member(p_namespace uuid, p_user uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.remove_member(p_namespace uuid, p_user uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.remove_member(p_namespace uuid, p_user uuid) TO service_role;
GRANT ALL ON FUNCTION public.remove_member(p_namespace uuid, p_user uuid) TO authenticated;


--
-- Name: FUNCTION request_beta_access(p_email text, p_note text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.request_beta_access(p_email text, p_note text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.request_beta_access(p_email text, p_note text) TO service_role;
GRANT ALL ON FUNCTION public.request_beta_access(p_email text, p_note text) TO anon;
GRANT ALL ON FUNCTION public.request_beta_access(p_email text, p_note text) TO authenticated;


--
-- Name: FUNCTION restore_namespace(p_namespace uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.restore_namespace(p_namespace uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.restore_namespace(p_namespace uuid) TO service_role;


--
-- Name: FUNCTION revert_change(p_namespace uuid, p_change bigint, p_force boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.revert_change(p_namespace uuid, p_change bigint, p_force boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.revert_change(p_namespace uuid, p_change bigint, p_force boolean) TO authenticated;
GRANT ALL ON FUNCTION public.revert_change(p_namespace uuid, p_change bigint, p_force boolean) TO service_role;


--
-- Name: FUNCTION revoke_namespace_invite(p_invite uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.revoke_namespace_invite(p_invite uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.revoke_namespace_invite(p_invite uuid) TO service_role;
GRANT ALL ON FUNCTION public.revoke_namespace_invite(p_invite uuid) TO authenticated;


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
-- Name: FUNCTION set_member_role(p_namespace uuid, p_user uuid, p_role text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.set_member_role(p_namespace uuid, p_user uuid, p_role text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_member_role(p_namespace uuid, p_user uuid, p_role text) TO service_role;
GRANT ALL ON FUNCTION public.set_member_role(p_namespace uuid, p_user uuid, p_role text) TO authenticated;


--
-- Name: FUNCTION set_namespace_plan(p_namespace uuid, p_plan text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.set_namespace_plan(p_namespace uuid, p_plan text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_namespace_plan(p_namespace uuid, p_plan text) TO service_role;


--
-- Name: FUNCTION submit_feedback(p_rating integer, p_would_pay text, p_price_note text, p_message text, p_page text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.submit_feedback(p_rating integer, p_would_pay text, p_price_note text, p_message text, p_page text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.submit_feedback(p_rating integer, p_would_pay text, p_price_note text, p_message text, p_page text) TO authenticated;
GRANT ALL ON FUNCTION public.submit_feedback(p_rating integer, p_would_pay text, p_price_note text, p_message text, p_page text) TO service_role;


--
-- Name: FUNCTION unresolved_links(p_namespace uuid, p_id text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.unresolved_links(p_namespace uuid, p_id text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.unresolved_links(p_namespace uuid, p_id text) TO authenticated;
GRANT ALL ON FUNCTION public.unresolved_links(p_namespace uuid, p_id text) TO service_role;


--
-- Name: FUNCTION usage_record(p_user uuid, p_ms integer, p_bytes bigint); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.usage_record(p_user uuid, p_ms integer, p_bytes bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION public.usage_record(p_user uuid, p_ms integer, p_bytes bigint) TO service_role;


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
-- Name: TABLE namespace_invites; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.namespace_invites TO service_role;
GRANT SELECT ON TABLE public.namespace_invites TO authenticated;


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
create trigger on_auth_user_confirmed after insert or update of email_confirmed_at on auth.users for each row execute function private.on_user_confirmed();

-- Live updates to the viewer.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'entry') then
    alter publication supabase_realtime add table public.entry;
  end if;
end $$;

-- Pictures: the storage bucket and who may read and add.
do $$
begin
  if to_regclass('storage.objects') is null or to_regclass('storage.buckets') is null then
    raise notice 'Storage is not installed here: entry-pictures bucket and policies skipped (enable [storage] in config.toml and run this migration again)';
    return;
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('entry-pictures', 'entry-pictures', false, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
  on conflict (id) do update
    set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

  drop policy if exists entry_pictures_read on storage.objects;
  drop policy if exists entry_pictures_add on storage.objects;
  create policy entry_pictures_read on storage.objects for select to authenticated
    using (bucket_id = 'entry-pictures' and private.picture_ok(name, false));
  create policy entry_pictures_add on storage.objects for insert to authenticated
    with check (bucket_id = 'entry-pictures' and private.picture_ok(name, true));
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
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('lifecycle.export_only_days', '30', 'Days it then stays export-only', '2026-12-01 19:15:21.807526+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('lifecycle.hidden_days', '30', 'Days it then stays hidden before deletion', '2026-12-01 19:15:21.807526+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('lifecycle.reminder_days_before', '7', 'Reminder this many days before the next lifecycle step', '2026-12-01 19:15:21.807526+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('invite.expiry_days', '14', 'PLACEHOLDER: days an invite stays valid', '2026-12-01 19:15:21.807526+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('billing.managed_payments', 'true', 'Whether Checkout sessions turn on Stripe Managed Payments (merchant of record)', '2026-12-01 19:15:22.610024+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('billing.active_statuses', '["active", "trialing", "past_due"]', 'Stripe subscription statuses that keep the plan on (past_due covers the payment retry window)', '2026-12-01 19:15:22.610024+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('feedback.per_day', '20', 'Most feedback submissions one person may send in a day', '2026-12-01 19:15:22.921536+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('beta.week4_days', '21', 'Days after sign-up from which a write counts as week-4 activity', '2026-12-01 19:15:22.921536+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('billing.gift_max_months', '12', 'Longest trial an admin can gift or extend at once, in months', '2026-12-01 19:15:23.132912+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('hierarchy.max_depth', '8', 'Deepest a parent chain may go (a root is depth 1)', '2026-12-01 19:15:23.362888+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('billing.trial_days', '14', 'Days of free trial on a first Personal checkout (0 turns the trial off)', '2026-12-01 19:15:23.427542+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('beta.requests_per_day', '200', 'Most beta requests accepted in a day, across everyone (a guard against flooding)', '2026-12-01 19:15:23.427542+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('cost.storage_per_gb_month', '0.125', 'USD per GB-month of database storage (Supabase list price; check your bill)', '2026-12-01 19:15:23.502833+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('cost.egress_per_gb', '0.09', 'USD per GB of response data (Supabase list price beyond the included quota)', '2026-12-01 19:15:23.502833+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('cost.invocation_per_million', '2.00', 'USD per million Edge Function invocations (Supabase list price beyond the included quota)', '2026-12-01 19:15:23.502833+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('cost.stripe_percent', '2.9', 'Stripe fee, percent of each charge (Managed Payments may be higher: check)', '2026-12-01 19:15:23.502833+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('cost.stripe_fixed_cents', '30', 'Stripe fee, fixed cents per charge', '2026-12-01 19:15:23.502833+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('billing.plans', '{"team": {"name": "Team", "currency": "usd", "interval": "month", "price_id": null, "tax_code": "txcd_10103001", "product_id": null, "amount_cents": 2000}, "family": {"name": "Family", "currency": "usd", "interval": "month", "price_id": null, "tax_code": "txcd_10103000", "product_id": null, "amount_cents": 1200}, "personal": {"name": "Personal", "currency": "usd", "interval": "month", "price_id": null, "tax_code": "txcd_10103000", "product_id": null, "amount_cents": 500}}', 'Paid plans: display name, price in cents, Stripe tax code, and the Stripe product and price ids', '2026-12-01 19:15:23.574916+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('billing.portal_configuration', 'null', 'Stripe customer portal configuration id (written by the setup route)', '2026-12-01 19:15:23.574916+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('beta.closed', 'false', 'Closed beta: plans cannot be bought and show as greyed out; people request access instead', '2026-12-01 19:15:23.635617+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('lifecycle.read_only_days', '30', 'Days a lapsed or departed namespace stays read-only', '2026-12-01 19:15:24.188544+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('billing.sellable_plans', '["personal"]', 'Plan keys that can be bought now (checkout refuses the rest; pages show them as coming soon)', '2026-12-01 19:15:23.707537+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('email.enabled', 'true', 'Send customer emails (false holds them in the outbox; old ones are then skipped)', '2026-12-01 19:15:23.818483+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('email.from', '"memr.io <no-reply@memr.io>"', 'Sender of customer emails', '2026-12-01 19:15:23.818483+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('email.reply_to', '"support@memr.io"', 'Where replies to customer emails go (null for none)', '2026-12-01 19:15:23.818483+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('email.delay_minutes', '2', 'Wait this long before sending a subscription email, so related webhook events settle first', '2026-12-01 19:15:23.818483+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('email.max_age_days', '3', 'An email still unsent after this many days past its send time is skipped, not sent late', '2026-12-01 19:15:23.818483+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('email.max_attempts', '5', 'Give up on an email after this many failed sends', '2026-12-01 19:15:23.818483+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('billing.auto_trial', 'true', 'Start a card-less free trial of Personal (billing.trial_days) when a new account is confirmed', '2026-12-01 19:15:23.920165+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('billing.ending_reminder_days', '7', 'Remind this many days before a paid plan that is set to end, ends', '2026-12-01 19:15:23.920165+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('billing.trial_reminder_days', '7', 'Remind this many days before any trial ends', '2026-12-01 19:15:23.920165+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('embedding.model', '"gte-small"', 'Embedding model stored with each vector and used for queries', '2026-12-01 19:15:24.083038+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('embedding.batch_size', '10', 'Entries embedded per call of the embed function', '2026-12-01 19:15:24.083038+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('embedding.max_attempts', '5', 'Tries per entry before the job is archived', '2026-12-01 19:15:24.083038+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('embedding.body_chars', '2000', 'How much of the body is embedded', '2026-12-01 19:15:24.083038+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('embedding.max_distance', '0.17', 'Cosine distance beyond which a meaning match is dropped. Provisional for gte-small (right answers 0.10 to 0.15, unrelated 0.20 and up on a small sample): recalibrate on the real data', '2026-12-01 19:15:24.083038+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('embedding.claim_seconds', '120', 'How long a claimed job is invisible to other workers', '2026-12-01 19:15:24.083038+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('lifecycle.personal_purge_enabled', 'false', 'Warn about, and then delete, the content of a personal space whose plan ended long ago (the privacy policy promises it)', '2026-12-01 19:15:24.85861+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('lifecycle.personal_purge_days', '90', 'Days after a personal plan ends before the content of the personal space is deleted', '2026-12-01 19:15:24.85861+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('lifecycle.personal_warning_days', '14', 'Email this many days before that deletion', '2026-12-01 19:15:24.85861+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('lifecycle.personal_min_notice_days', '7', 'Never delete sooner than this many days after the warning email was sent', '2026-12-01 19:15:24.85861+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('invite.emails_per_day', '20', 'Most invite emails one namespace can send in 24 hours', '2026-12-01 19:15:25.18006+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('mcp.rate_limit_default', '60', 'MCP requests per minute for a namespace whose plan has no rate_limit_per_minute', '2026-12-01 19:15:25.255388+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('mcp.user_rate_limit_per_minute', '300', 'MCP requests per minute for one person, across all namespaces and clients', '2026-12-01 19:15:25.255388+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('mcp.client_rate_limit_per_minute', '120', 'MCP requests per minute for one person through one connector client', '2026-12-01 19:15:25.255388+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('mcp.ip_failed_auth_per_minute', '60', 'Requests per minute from one IP address that fail authentication, before it is throttled', '2026-12-01 19:15:25.255388+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('picture.max_bytes', '5242880', 'Largest picture file in bytes (also the bucket limit; the web app shrinks bigger photos first, the MCP tool takes far less because a request body is capped)', '2026-12-01 19:15:25.416743+00', NULL);
INSERT INTO private.settings (key, value, description, updated_at, updated_by) VALUES ('picture.keep_days', '30', 'Days an unused picture file is kept (and how far back an undo is guaranteed to find its picture)', '2026-12-01 19:15:25.482356+00', NULL);
delete from private.settings_history;
