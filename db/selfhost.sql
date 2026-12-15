-- Self-hosted configuration, applied AFTER the hosted migrations: settings, schedules, and guards that only ever refuse.
-- (Anything that changes behavior belongs in a hosted migration or a documented decision, never here.)

-- 1. No hosted business schedules. In particular `memr-lifecycle` and `memr-purge` wind down and eventually DELETE
--    the data of lapsed plans; self-hosted promises that a lapsed license goes read-only and nothing is ever hidden or
--    deleted. The others (email, embed, pictures, rate pruning) talk to hosted Edge Functions through pg_net and vault
--    secrets that do not exist here; the Rust service does that work itself.
select cron.unschedule(jobid) from cron.job where jobname like 'memr-%';

-- 2. The license terms are the hosted `personal` plan: 1 seat, 1 namespace (already so in the hosted settings).
--    Hosted caps writes a month as a pricing placeholder; a person's own machine has no such cap.
update private.plan_settings set value = '100000000'::jsonb, description = 'Self-hosted: effectively unlimited'
 where plan = 'personal' and key in ('write_cap_month', 'rate_limit_per_minute');

-- 3. One user per install, enforced by the database and not only by the service: the license is "single user, single
--    namespace" (the second half is the plan's namespace_cap of 1, above). A second person can never be added.
create schema if not exists selfhost;
create or replace function selfhost.one_user() returns trigger language plpgsql as $$
begin
  if exists (select 1 from auth.users) then
    raise exception 'this install is licensed for one user';
  end if;
  return new;
end $$;
drop trigger if exists selfhost_one_user on auth.users;
create trigger selfhost_one_user before insert on auth.users for each row execute function selfhost.one_user();

-- 4. The service's own database role. It is NOT a superuser: it can only become `authenticated` per request (like PostgREST)
--    and ask who the owner is. Setup (migrations, the owner row, the plan) is done once, as the admin role, by `memrd init`.
--    The role itself is created by the image's first-run script (image/initdb/20-memr-app.sh) when MEMR_APP_PASSWORD is set.
create or replace function selfhost.owner() returns table (user_id uuid, namespace_id uuid)
  language sql stable security definer set search_path = '' as $$
  select u.id, n.id from auth.users u
    join public.namespaces n on n.billing_owner = u.id and n.kind = 'private'
   order by u.created_at limit 1
$$;
revoke all on function selfhost.owner() from public;
-- The owner's address, for whoami (the service role cannot read auth.users itself).
create or replace function selfhost.owner_email() returns text
  language sql stable security definer set search_path = '' as $$
  select u.email::text from auth.users u order by u.created_at limit 1
$$;
revoke all on function selfhost.owner_email() from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'memr_app') then
    grant usage on schema selfhost to memr_app;
    grant execute on function selfhost.owner() to memr_app;
    grant execute on function selfhost.owner_email() to memr_app;
  end if;
end $$;

-- 4b. Search by meaning. Hosted drains the embedding queue with an Edge Function that runs as `service_role`; here memrd does
--     it, and its login role is deliberately not service_role. These three functions are the only door: they hand out
--     queued text, store a vector, and queue entries that have none. Nothing else of service_role is lent to memr_app.
create or replace function selfhost.embedding_claim(p_limit int default null)
  returns table (msg_id bigint, namespace_id uuid, entry_id text, model text, text_hash text, content text)
  language sql security definer set search_path = '' as $$
  select c.msg_id, c.namespace_id, c.entry_id, c.model, c.text_hash, c.content from public.embedding_claim(p_limit) c
$$;
create or replace function selfhost.embedding_store(p_msg_id bigint, p_namespace uuid, p_entry text, p_model text, p_hash text, p_vec text)
  returns void language sql security definer set search_path = '' as $$
  select public.embedding_store(p_msg_id, p_namespace, p_entry, p_model, p_hash, p_vec)
$$;
create or replace function selfhost.embedding_enqueue_missing()
  returns int language sql security definer set search_path = '' as $$
  select private.embedding_enqueue_missing(null)
$$;
revoke all on function selfhost.embedding_claim(int), selfhost.embedding_store(bigint, uuid, text, text, text, text),
  selfhost.embedding_enqueue_missing() from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'memr_app') then
    grant execute on function selfhost.embedding_claim(int), selfhost.embedding_store(bigint, uuid, text, text, text, text),
      selfhost.embedding_enqueue_missing() to memr_app;
  end if;
end $$;

-- 5. Lanes: a person may delete any lane that has no events, built-in or not (decided 2026-12-01; hosted keeps "hide it
--    instead"). The hosted guard is copied with only the built-in refusal removed. A fresh install starts with four lanes
--    (life, career, relationship, travel): `memrd init` removes the other four built-ins from the new namespace, and only then,
--    so the seeding in the hosted migrations stays as it is and a lane someone deleted or re-added is never touched later.
create or replace function private.tg_lane_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if new.namespace_id <> old.namespace_id or new.key <> old.key or new.builtin <> old.builtin then
      raise exception 'a lane''s key cannot be changed: add a new lane and move the events';
    end if;
    return new;
  end if;
  if not exists (select 1 from public.namespaces where id = old.namespace_id) then return old; end if;
  if exists (select 1 from public.entry where namespace_id = old.namespace_id and kind = 'event' and lane = old.key and not deleted) then
    raise exception 'lane "%" still has events: move them to another lane first, or hide the lane', old.key;
  end if;
  return old;
end $$;

-- 5b. [[Links]] resolve by title (private.resolve_wikilink): an index on it, so that is one lookup and not a read of every
--     entry. Only makes things faster; a large import used to spend most of its time there.
create index if not exists entry_title_lower_idx on public.entry (namespace_id, lower(title)) where not deleted;

-- 6. Import: load a `memr-export` v1 file (the app's "download everything" format) into the owner's home namespace.
--    It only adds. An entry whose id is already here is left as it is, so running it twice changes nothing. Ids, text and
--    dates are kept, including created/updated times; the file's history is not replayed (each entry gets a new "create"
--    change, by "import"). A picture pointer is kept only when its path is one of `p_pictures`: the files the service has
--    taken from an export bundle (a .zip) and is about to store; any other pointer is dropped and counted, as a plain JSON
--    export carries no picture files. The kept paths come back as `pictures_kept`. Links that leave the exported
--    namespace are skipped. All or nothing: one bad row and nothing is imported.
--    Meant to be called by the service's own role, with no `set role`: the database's triggers then treat it as trusted,
--    which is what lets the original timestamps stand and keeps an import out of the write counters.
drop function if exists selfhost.import(jsonb);
create or replace function selfhost.import(p_doc jsonb, p_pictures text[] default '{}')
  returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  uid uuid; ns uuid; n int; k int; bad text; one record; stmt text; purging text := current_setting('memr.purging', true);
  added int := 0; skipped int := 0; links int := 0; links_skipped int := 0; lanes int := 0; pictures int := 0; orphans int := 0;
  kept jsonb;
begin
  if p_doc ->> 'format' is distinct from 'memr-export' or p_doc ->> 'version' is distinct from '1'
     or jsonb_typeof(p_doc -> 'entries') is distinct from 'array' then
    raise exception 'not a memr export (version 1)';
  end if;
  select o.user_id, o.namespace_id into uid, ns from selfhost.owner() o;
  if uid is null then raise exception 'not set up yet: run memrd init'; end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('memr.exempt_quota', 'on', true);
  perform set_config('memr.actor', 'import', true);

  -- Lanes first (events need theirs). The file's own definitions when it has them, else one named after the key.
  insert into public.lane (namespace_id, key, label, color, position, hidden, builtin)
  select ns, k.key, coalesce(l ->> 'label', initcap(translate(k.key, '-_', '  '))), l ->> 'color',
         (select coalesce(max(position), -1) from public.lane where namespace_id = ns) + row_number() over (order by k.key),
         coalesce((l ->> 'hidden')::boolean, false), false
  from (select distinct x ->> 'lane' as key from jsonb_array_elements(p_doc -> 'entries') x
         where x ->> 'kind' = 'event' and x ->> 'lane' is not null) k
  left join lateral (select y as l from jsonb_array_elements(coalesce(p_doc -> 'lanes', '[]')) y where y ->> 'key' = k.key limit 1) f on true
  on conflict (namespace_id, key) do nothing;
  get diagnostics lanes = row_count;

  -- The entries that are new here, worked on as a set (a large file is thousands of rows): one row each, in file order.
  if to_regclass('pg_temp.memr_import') is not null then drop table pg_temp.memr_import; end if;
  create temp table memr_import (ord bigint primary key, id text not null, parent text, lvl int, r jsonb not null) on commit drop;
  insert into pg_temp.memr_import (ord, id, parent, r)
  select x.ord, x.e ->> 'id', x.e ->> 'parent_id', x.e from jsonb_array_elements(p_doc -> 'entries') with ordinality x(e, ord)
   where not exists (select 1 from public.entry h where h.namespace_id = ns and h.id = x.e ->> 'id');
  get diagnostics n = row_count;
  skipped := jsonb_array_length(p_doc -> 'entries') - n;
  create index on pg_temp.memr_import (id);
  analyze pg_temp.memr_import;
  select id into bad from pg_temp.memr_import group by id having count(*) > 1 limit 1;
  if bad is not null then raise exception 'could not import "%": it is in the file twice', bad; end if;

  -- A parent that is neither here nor in the file is dropped from its child. A picture stays only if its file is coming.
  update pg_temp.memr_import t set parent = null, r = t.r - 'parent_id'
   where t.parent is not null
     and not exists (select 1 from public.entry h where h.namespace_id = ns and h.id = t.parent and not h.deleted)
     and not exists (select 1 from pg_temp.memr_import p where p.id = t.parent);
  get diagnostics orphans = row_count;
  update pg_temp.memr_import t set r = jsonb_set(t.r, '{data}', (t.r -> 'data') - 'picture')
   where t.r -> 'data' ? 'picture' and (t.r #>> '{data,picture,path}' = any(coalesce(p_pictures, '{}'))) is not true;
  get diagnostics pictures = row_count;

  -- Parents before children: an entry's level is its depth below the nearest parent that is already here (or none).
  -- One that no level reaches is inside a circle.
  with recursive lv (id, d) as (
    select t.id, 0 from pg_temp.memr_import t
     where t.parent is null or not exists (select 1 from pg_temp.memr_import p where p.id = t.parent)
    union all
    select t.id, lv.d + 1 from pg_temp.memr_import t join lv on t.parent = lv.id)
  update pg_temp.memr_import t set lvl = lv.d from lv where lv.id = t.id;
  select id into bad from pg_temp.memr_import where lvl is null order by ord limit 1;
  if bad is not null then raise exception 'entries are inside each other in a circle (for example "%")', bad; end if;

  -- One statement per level; the triggers still see every row. $4 picks out a single entry, used only to name a bad one.
  stmt := $q$insert into public.entry (namespace_id, id, kind, type, title, summary, body, data, lane, importance, start_date,
      start_prec, end_date, end_prec, ongoing, sort_start, sort_end, date_status, parent_id, confidence, source, visibility,
      sensitive, deleted, created_at, updated_at, created_by, updated_by, private_to)
    select e.namespace_id, e.id, e.kind, e.type, e.title, e.summary, e.body, e.data, e.lane, e.importance, e.start_date,
      e.start_prec, e.end_date, e.end_prec, e.ongoing, e.sort_start, e.sort_end, e.date_status, e.parent_id, e.confidence,
      e.source, e.visibility, e.sensitive, e.deleted, e.created_at, e.updated_at, e.created_by, e.updated_by,
      -- inside a private page: private to the same person (the entry_private trigger's rule)
      (select p.private_to from public.entry p where p.namespace_id = $1 and p.id = e.parent_id)
    from pg_temp.memr_import t
    cross join lateral jsonb_populate_record(null::public.entry,
      jsonb_build_object('summary', '', 'body', '', 'data', '{}'::jsonb, 'importance', 6, 'ongoing', false,
        'date_status', 'needs_date', 'confidence', 'confirmed', 'source', '', 'visibility', 'private', 'sensitive', false,
        'created_at', now(), 'updated_at', now())
      || t.r || jsonb_build_object('namespace_id', $1, 'deleted', false, 'private_to', null, 'created_by', $2, 'updated_by', $2)
      -- entries are only readable inside their namespace: an old 'public' (it never meant anything) comes in as private
      || case when t.r ->> 'visibility' = 'public' then '{"visibility": "private"}'::jsonb else '{}'::jsonb end) e
    where t.lvl = $3 and ($4::text is null or t.id = $4)
    order by t.ord$q$;
  -- The per-row history, [[mention]] and private-page triggers are held off while the rows go in (`memr.purging`); their
  -- work is done here instead, once for the lot: row by row, each mention check read every entry, and a large import took
  -- minutes.
  perform set_config('memr.purging', 'on', true);
  for k in select distinct t.lvl from pg_temp.memr_import t order by 1 loop
    begin
      execute stmt using ns, uid, k, null::text;
    exception when others then
      -- Something in this level was refused: try its entries one at a time to name the bad one (nothing is kept either way).
      for one in select t.id from pg_temp.memr_import t where t.lvl = k order by t.ord loop
        begin
          execute stmt using ns, uid, k, one.id;
        exception when others then
          raise exception 'could not import "%": %', one.id, sqlerrm;
        end;
      end loop;
      raise;
    end;
  end loop;
  perform set_config('memr.purging', coalesce(purging, ''), true);
  select count(*) into added from pg_temp.memr_import;

  -- Each new entry's "create" change, as the entry_history trigger writes it.
  insert into public.history (namespace_id, actor, action, tbl, row_id, batch_id, reason, before, after, private_to)
  select e.namespace_id, private.history_actor(),
         case when private.is_trusted() and coalesce(current_setting('memr.action', true), '') <> ''
              then current_setting('memr.action', true) else 'create' end,
         case when e.kind = 'event' then 'event' else 'entity' end, e.id, private.history_batch(), private.history_reason(),
         null, to_jsonb(e) - 'fts', e.private_to
    from pg_temp.memr_import t join public.entry e on e.namespace_id = ns and e.id = t.id
   order by t.lvl, t.ord;

  -- Mentions, as the entry_mentions trigger keeps them: for the new entries, and for those already here whose text
  -- names one of them (by id, or by a title, which may now resolve or, shared, stop resolving).
  perform private.sync_mentions(ns, array(
    select t.id from pg_temp.memr_import t
    union
    select s.id from public.entry s, lateral private.wikilink_targets(s.summary || E'\n' || s.body) w
     where s.namespace_id = ns and not s.deleted and position('[[' in s.summary || s.body) > 0
       and not exists (select 1 from pg_temp.memr_import t where t.id = s.id)
       and (btrim(w) in (select t.id from pg_temp.memr_import t)
            or lower(btrim(w)) in (select lower(t.r ->> 'title') from pg_temp.memr_import t))));

  -- Links. "mention" links come from the text, and were made just above.
  with l as (select y from jsonb_array_elements(coalesce(p_doc -> 'links', '[]')) y where y ->> 'role' is distinct from 'mention'),
  ok as (select y from l
          where y ->> 'to_namespace_id' is not distinct from y ->> 'namespace_id'
            and exists (select 1 from public.entry h where h.namespace_id = ns and h.id = y ->> 'from_id')
            and exists (select 1 from public.entry h where h.namespace_id = ns and h.id = y ->> 'to_id')),
  ins as (insert into public.link (namespace_id, from_id, to_namespace_id, to_id, role, created_at, created_by)
          select ns, y ->> 'from_id', ns, y ->> 'to_id', coalesce(y ->> 'role', 'related'),
                 coalesce((y ->> 'created_at')::timestamptz, now()), uid from ok
          on conflict do nothing returning 1)
  select (select count(*) from ins), (select count(*) from l) - (select count(*) from ok) into links, links_skipped;

  select coalesce(jsonb_agg(t.r #>> '{data,picture,path}' order by t.ord), '[]') into kept
    from pg_temp.memr_import t where t.r -> 'data' ? 'picture';
  drop table pg_temp.memr_import;
  return jsonb_build_object('added', added, 'already_here', skipped, 'links', links, 'links_skipped', links_skipped,
    'lanes_added', lanes, 'pictures_dropped', pictures, 'parents_dropped', orphans, 'pictures_kept', kept);
end $$;
revoke all on function selfhost.import(jsonb, text[]) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'memr_app') then
    grant execute on function selfhost.import(jsonb, text[]) to memr_app;
  end if;
end $$;
