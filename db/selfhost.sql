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

-- 6. Import: load a `memr-export` v1 file (the app's "download everything" format) into the owner's home namespace.
--    It only adds. An entry whose id is already here is left as it is, so running it twice changes nothing. Ids, text and
--    dates are kept, including created/updated times; the file's history is not replayed (each entry gets a new "create"
--    change, by "import"). Picture files are not in an export, so picture pointers are dropped; links that leave the
--    exported namespace are skipped. All or nothing: one bad row and nothing is imported.
--    Meant to be called by the service's own role, with no `set role`: the database's triggers then treat it as trusted,
--    which is what lets the original timestamps stand and keeps an import out of the write counters.
create or replace function selfhost.import(p_doc jsonb)
  returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  uid uuid; ns uuid; r jsonb; e public.entry; todo jsonb; later jsonb; n int;
  added int := 0; skipped int := 0; links int := 0; links_skipped int := 0; lanes int := 0; pictures int := 0; orphans int := 0;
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

  -- Entries, parents before children. A parent that is neither here nor in the file is dropped from its child.
  select coalesce(jsonb_agg(x), '[]') into todo from jsonb_array_elements(p_doc -> 'entries') x
   where not exists (select 1 from public.entry h where h.namespace_id = ns and h.id = x ->> 'id');
  skipped := jsonb_array_length(p_doc -> 'entries') - jsonb_array_length(todo);
  while jsonb_array_length(todo) > 0 loop
    later := '[]';
    n := 0;
    for r in select * from jsonb_array_elements(todo) loop
      if r ->> 'parent_id' is not null
         and not exists (select 1 from public.entry h where h.namespace_id = ns and h.id = r ->> 'parent_id' and not h.deleted) then
        if exists (select 1 from jsonb_array_elements(todo) t where t ->> 'id' = r ->> 'parent_id') then
          later := later || jsonb_build_array(r);
          continue;
        end if;
        r := r - 'parent_id';
        orphans := orphans + 1;
      end if;
      if r -> 'data' ? 'picture' then
        r := jsonb_set(r, '{data}', (r -> 'data') - 'picture');
        pictures := pictures + 1;
      end if;
      e := jsonb_populate_record(null::public.entry,
        jsonb_build_object('summary', '', 'body', '', 'data', '{}'::jsonb, 'importance', 6, 'ongoing', false,
          'date_status', 'needs_date', 'confidence', 'confirmed', 'source', '', 'visibility', 'private', 'sensitive', false,
          'created_at', now(), 'updated_at', now())
        || r || jsonb_build_object('namespace_id', ns, 'deleted', false, 'private_to', null, 'created_by', uid, 'updated_by', uid));
      begin
        insert into public.entry (namespace_id, id, kind, type, title, summary, body, data, lane, importance, start_date, start_prec,
          end_date, end_prec, ongoing, sort_start, sort_end, date_status, parent_id, confidence, source, visibility, sensitive,
          deleted, created_at, updated_at, created_by, updated_by, private_to)
        values (e.namespace_id, e.id, e.kind, e.type, e.title, e.summary, e.body, e.data, e.lane, e.importance, e.start_date, e.start_prec,
          e.end_date, e.end_prec, e.ongoing, e.sort_start, e.sort_end, e.date_status, e.parent_id, e.confidence, e.source, e.visibility,
          e.sensitive, e.deleted, e.created_at, e.updated_at, e.created_by, e.updated_by, e.private_to);
      exception when others then
        raise exception 'could not import "%": %', e.id, sqlerrm;
      end;
      added := added + 1;
      n := n + 1;
    end loop;
    if n = 0 then raise exception 'entries are inside each other in a circle (for example "%")', later -> 0 ->> 'id'; end if;
    todo := later;
  end loop;

  -- Links. "mention" links come from the text, and the entry triggers have already made them.
  for r in select * from jsonb_array_elements(coalesce(p_doc -> 'links', '[]')) loop
    continue when r ->> 'role' = 'mention';
    if r ->> 'to_namespace_id' is distinct from r ->> 'namespace_id'
       or not exists (select 1 from public.entry h where h.namespace_id = ns and h.id = r ->> 'from_id')
       or not exists (select 1 from public.entry h where h.namespace_id = ns and h.id = r ->> 'to_id') then
      links_skipped := links_skipped + 1;
      continue;
    end if;
    insert into public.link (namespace_id, from_id, to_namespace_id, to_id, role, created_at, created_by)
    values (ns, r ->> 'from_id', ns, r ->> 'to_id', coalesce(r ->> 'role', 'related'), coalesce((r ->> 'created_at')::timestamptz, now()), uid)
    on conflict do nothing;
    get diagnostics n = row_count;
    links := links + n;
  end loop;

  return jsonb_build_object('added', added, 'already_here', skipped, 'links', links, 'links_skipped', links_skipped,
    'lanes_added', lanes, 'pictures_dropped', pictures, 'parents_dropped', orphans);
end $$;
revoke all on function selfhost.import(jsonb) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'memr_app') then
    grant execute on function selfhost.import(jsonb) to memr_app;
  end if;
end $$;
