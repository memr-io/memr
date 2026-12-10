-- A note's id follows its name. An id is made from the name (note:shopping-list), but it used to keep the name the note
-- was created with, so after a rename it named something else. Now renaming a note gives it the id a new note of that name
-- would get, with a short suffix when that one is taken.
--
--  * Every old id keeps working: private.entry_alias remembers it, [[old id]] links resolve through it, and the service
--    asks public.resolve_entry_ids before it looks anything up. New notes are never given an id that is an alias.
--  * Parents, links, vectors, the usage log and the history follow. Moving an id is not an edit: the entries inside a
--    renamed page get no history row, no write is counted and their updated_at stays.
--  * The id moves when the transaction commits (a deferred trigger), so save_entry, revert_change and a plain update all
--    work with one id from start to end, and undoing a rename brings the old id back.
--  * Only notes (people, places, pages, to-dos, ...); an event keeps its id.

-- No foreign key to entry: the alias is written before the id moves, and one that points at nothing resolves to nothing.
create table private.entry_alias (
  namespace_id uuid not null references public.namespaces(id) on delete cascade,
  old_id       text not null,
  id           text not null,
  primary key (namespace_id, old_id)
);
create index entry_alias_id_idx on private.entry_alias (namespace_id, id);
alter table private.entry_alias enable row level security;
create policy entry_alias_select on private.entry_alias for select to authenticated
  using (private.can_read(namespace_id) and private.entry_visible(namespace_id, id));
revoke all on private.entry_alias from public, anon, authenticated;
grant select on private.entry_alias to authenticated;
grant all on private.entry_alias to service_role;

-- The current id of each of these that is an old id, as {old: current}; ids that are current or unknown are left out.
create function public.resolve_entry_ids(p_namespace uuid, p_ids text[]) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_object_agg(a.old_id, a.id), '{}'::jsonb)
  from private.entry_alias a
  where a.namespace_id = p_namespace and a.old_id = any(p_ids)
    and not exists (select 1 from public.entry e where e.namespace_id = a.namespace_id and e.id = a.old_id)
$$;
revoke all on function public.resolve_entry_ids(uuid, text[]) from public, anon;
grant execute on function public.resolve_entry_ids(uuid, text[]) to authenticated, service_role;

-- The id a name makes, as the service makes it (memr-core's slug).
create function private.slug(p_text text) returns text
language sql immutable set search_path = '' as $$
  select coalesce(nullif(btrim(regexp_replace(lower(p_text collate "C"), '[^a-z0-9]+', '-', 'g'), '-'), ''), 'x')
$$;

-- Whether an update only follows an id that moved. The alias is the proof: only private.move_entry_id writes one.
create function private.only_ids_followed(o public.entry, n public.entry) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  if o.id = n.id and o.parent_id is not distinct from n.parent_id then return false; end if;
  if (to_jsonb(o) - 'fts' - 'id' - 'parent_id') <> (to_jsonb(n) - 'fts' - 'id' - 'parent_id') then return false; end if;
  return (o.id = n.id or exists (select 1 from private.entry_alias a
                                 where a.namespace_id = n.namespace_id and a.old_id = o.id and a.id = n.id))
     and (o.parent_id is not distinct from n.parent_id
          or exists (select 1 from private.entry_alias a
                     where a.namespace_id = n.namespace_id and a.old_id = o.parent_id and a.id = n.parent_id));
end $$;

-- An [[old id]] link still finds its note.
create or replace function private.resolve_wikilink(p_namespace uuid, p_target text) returns text
language sql stable set search_path = '' as $$
  select coalesce(
    (select e.id from public.entry e where e.namespace_id = p_namespace and e.id = btrim(p_target) and not e.deleted),
    (select min(e.id) from public.entry e where e.namespace_id = p_namespace and not e.deleted and lower(e.title) = lower(btrim(p_target))
       having count(*) = 1),
    (select e.id from private.entry_alias a join public.entry e on e.namespace_id = a.namespace_id and e.id = a.id
      where a.namespace_id = p_namespace and a.old_id = btrim(p_target) and not e.deleted))
$$;

create or replace function private.tg_entry_before() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare trusted boolean := private.is_trusted();
begin
  if tg_op = 'UPDATE' and private.only_author_cleared(old, new) then return new; end if;
  if tg_op = 'UPDATE' and private.only_ids_followed(old, new) then return new; end if;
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

create or replace function private.tg_entry_history() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare act text;
begin
  if coalesce(current_setting('memr.purging', true), '') = 'on' and private.is_trusted() then return new; end if;
  if tg_op = 'UPDATE' and (private.entry_unchanged(old, new) or private.only_author_cleared(old, new) or private.only_ids_followed(old, new)) then return new; end if;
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

create or replace function private.tg_entry_parent() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare pk text; cyc boolean; depth int; maxd int := coalesce(private.int_setting('hierarchy.max_depth'), 8);
begin
  if new.parent_id is null then return new; end if;
  if tg_op = 'UPDATE' and old.parent_id is not distinct from new.parent_id and old.kind = new.kind then return new; end if;
  if tg_op = 'UPDATE' and private.only_ids_followed(old, new) then return new; end if;
  -- Undo can bring back the id a page had before it was renamed.
  if not exists (select 1 from public.entry where namespace_id = new.namespace_id and id = new.parent_id) then
    new.parent_id := coalesce((select a.id from private.entry_alias a where a.namespace_id = new.namespace_id and a.old_id = new.parent_id), new.parent_id);
  end if;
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

create or replace function private.tg_entry_picture() RETURNS trigger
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
  -- Undo can bring back a picture stored before the entry was renamed: it is in the folder of the old id.
  if exists (select 1 from private.entry_alias a where a.namespace_id = new.namespace_id and a.id = new.id
               and a.old_id = split_part(p ->> 'path', '/', 2)) then
    folder := new.namespace_id::text || '/' || split_part(p ->> 'path', '/', 2) || '/';
  end if;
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

-- The ids in one row of a link's history, after p_old became p_new in p_namespace.
create function private.link_row_ids(p_row jsonb, p_namespace uuid, p_old text, p_new text) returns jsonb
language sql immutable set search_path = '' as $$
  select p_row
    || case when p_row ->> 'from_id' = p_old and p_row ->> 'namespace_id' = p_namespace::text
            then jsonb_build_object('from_id', p_new) else '{}'::jsonb end
    || case when p_row ->> 'to_id' = p_old and coalesce(p_row ->> 'to_namespace_id', p_namespace::text) = p_namespace::text
            then jsonb_build_object('to_id', p_new) else '{}'::jsonb end
$$;

create function private.move_entry_id(p_namespace uuid, p_old text, p_new text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  e public.entry;
  v_reason text := current_setting('memr.reason', true);
begin
  delete from private.entry_alias where namespace_id = p_namespace and old_id = p_new;
  update private.entry_alias set id = p_new where namespace_id = p_namespace and id = p_old;
  insert into private.entry_alias (namespace_id, old_id, id) values (p_namespace, p_old, p_new)
  on conflict (namespace_id, old_id) do update set id = excluded.id;

  -- A vector its entry should no longer have refuses to be updated (tg_embedding_guard), so it can't follow.
  delete from public.embedding em using public.entry x
   where em.namespace_id = p_namespace and em.entry_id = p_old
     and x.namespace_id = em.namespace_id and x.id = em.entry_id and not private.embeddable(x);

  -- One statement, so the parent key holds when it ends. Links and vectors follow by their foreign keys.
  update public.entry
     set id = case when id = p_old then p_new else id end,
         parent_id = case when parent_id = p_old then p_new else parent_id end
   where namespace_id = p_namespace and (id = p_old or parent_id = p_old);
  select * into strict e from public.entry where namespace_id = p_namespace and id = p_new;

  -- The history stays the note's own: who may see a row, and what undo does with it, go by these ids.
  update public.history set row_id = p_new where namespace_id = p_namespace and row_id = p_old;
  update public.history h
     set before = private.link_row_ids(h.before, p_namespace, p_old, p_new),
         after = private.link_row_ids(h.after, p_namespace, p_old, p_new)
   where h.tbl = 'link'
     and h.namespace_id in (select p_namespace union
                            select l.namespace_id from public.link l where l.to_namespace_id = p_namespace and l.to_id = p_new)
     and p_old in (h.before ->> 'from_id', h.before ->> 'to_id', h.after ->> 'from_id', h.after ->> 'to_id');
  update public.tool_calls set entry_ids = array_replace(entry_ids, p_old, p_new)
   where namespace_id = p_namespace and p_old = any(entry_ids);

  -- The rename queued the note under its old id.
  if private.embeddable(e) then
    perform pgmq.send('embedding_jobs', jsonb_build_object('g', p_namespace, 'e', p_new));
  end if;

  -- Text that links by id names the new one.
  perform set_config('memr.reason', left(format('links follow %s to %s', p_old, p_new), 300), true);
  update public.entry x
     set summary = private.rename_wikilinks(x.summary, p_old, p_new), body = private.rename_wikilinks(x.body, p_old, p_new)
   where x.namespace_id = p_namespace and not x.deleted
     and exists (select 1 from public.link l where l.namespace_id = x.namespace_id and l.from_id = x.id and l.role = 'mention'
                   and l.to_namespace_id = p_namespace and l.to_id = p_new)
     and (private.rename_wikilinks(x.summary, p_old, p_new) <> x.summary or private.rename_wikilinks(x.body, p_old, p_new) <> x.body);
  perform set_config('memr.reason', coalesce(v_reason, ''), true);
end $$;

create function private.tg_note_id() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  e public.entry;
  v_base text;
  v_id text;
begin
  if coalesce(current_setting('memr.purging', true), '') = 'on' then return null; end if;
  -- As it is now: the transaction may have renamed it again, or an earlier firing may have moved it already.
  select * into e from public.entry
   where namespace_id = new.namespace_id and id = new.id and kind = 'note' and not deleted for update;
  if not found or private.slug(e.title) = private.slug(old.title) then return null; end if;
  v_base := e.type || ':' || private.slug(e.title);
  if e.id = v_base then return null; end if;
  perform pg_advisory_xact_lock(hashtext('memr.note_id'), hashtext(e.namespace_id::text || '/' || v_base));
  v_id := v_base;
  while exists (select 1 from public.entry x where x.namespace_id = e.namespace_id and x.id = v_id)
     or exists (select 1 from private.entry_alias a where a.namespace_id = e.namespace_id and a.old_id = v_id and a.id <> e.id) loop
    -- It already has this name's id, suffix and all.
    if starts_with(e.id, v_base || '-') and substr(e.id, length(v_base) + 2) ~ '^[0-9a-f]{4}$' then return null; end if;
    v_id := v_base || '-' || substr(md5(gen_random_uuid()::text), 1, 4);
  end loop;
  perform private.move_entry_id(e.namespace_id, e.id, v_id);
  return null;
end $$;

create constraint trigger entry_note_id after update of title on public.entry
  deferrable initially deferred for each row
  when (new.kind = 'note' and old.title is distinct from new.title)
  execute function private.tg_note_id();

revoke all on function private.move_entry_id(uuid, text, text), private.tg_note_id() from public, anon, authenticated;
