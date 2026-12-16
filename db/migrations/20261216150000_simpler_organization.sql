-- Simpler organization: three kinds of entry (to-do, event, note), and where each may sit.
--   * A to-do sits inside anything; a note only inside a note that is not a to-do; an event only inside an event. A to-do's
--     own log (a log note the tools keep inside a work ticket) is the one note allowed inside a to-do.
--   * A memory (a remembered moment) is an event now, not a note: each one becomes an event with a vague date (the year it
--     was written, flagged needs_date), keeping its id, text and links, in the lane its words suggest or "life".
--   * A note found inside a to-do moves to the nearest note above the to-do (or the top level), and the to-do links to it.
-- Every change is an ordinary update (history, Recent changes) with its reason, each move is listed in the log of the
-- project above it, and the rows as they were are kept in private.organization_moves, so
-- private.undo_simpler_organization() can put them back. private.simpler_organization(true) only counts.

create table private.organization_moves (
  n            bigserial primary key,
  namespace_id uuid not null references public.namespaces(id) on delete cascade,
  entry_id     text not null,
  what         text not null,
  before       jsonb,
  at           timestamptz not null default now()
);
alter table private.organization_moves enable row level security;
revoke all on private.organization_moves from public, anon, authenticated;
grant all on private.organization_moves to service_role;

-- The rule, now also in the database.
create or replace function private.tg_entry_parent() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare pk text; pt text; cyc boolean; depth int; maxd int := coalesce(private.int_setting('hierarchy.max_depth'), 8);
begin
  if new.parent_id is null then return new; end if;
  -- private.undo_simpler_organization puts entries back where they were, even where the rule no longer allows it.
  if coalesce(current_setting('memr.org_undo', true), '') = 'on' and private.is_trusted() then return new; end if;
  if tg_op = 'UPDATE' and old.parent_id is not distinct from new.parent_id and old.kind = new.kind then return new; end if;
  if tg_op = 'UPDATE' and private.only_ids_followed(old, new) then return new; end if;
  -- Undo can bring back the id a page had before it was renamed.
  if not exists (select 1 from public.entry where namespace_id = new.namespace_id and id = new.parent_id) then
    new.parent_id := coalesce((select a.id from private.entry_alias a where a.namespace_id = new.namespace_id and a.old_id = new.parent_id), new.parent_id);
  end if;
  if new.parent_id = new.id then raise exception 'an entry cannot be its own parent'; end if;
  select kind, type into pk, pt from public.entry where namespace_id = new.namespace_id and id = new.parent_id and not deleted;
  if not found then raise exception 'unknown parent "%"', new.parent_id; end if;
  if new.kind = 'event' and pk <> 'event' then
    raise exception 'an event can only sit inside another event: link it from the note with [[Title]] instead';
  end if;
  if new.kind = 'note' and new.type <> 'todo' and pk = 'event' then
    raise exception 'a note can only sit inside another note: link it from the event with [[Title]] instead';
  end if;
  -- An import (memr.purging) brings old files in as they were; private.simpler_organization() tidies them.
  if new.kind = 'note' and new.type <> 'todo' and pt = 'todo' and coalesce(new.data ->> 'subkind', '') <> 'log'
     and coalesce(current_setting('memr.purging', true), '') <> 'on' then
    raise exception 'a note can''t sit inside a to-do (only to-dos can): put it beside the to-do (in the to-do''s parent, or nowhere) and link it from the to-do with [[Title]]';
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

-- The nearest entry above p_id (p_id itself first) that matches: a note that is not a to-do, or a project.
create function private.org_above(p_namespace uuid, p_id text, p_project boolean) returns public.entry
language sql stable set search_path = '' as $$
  with recursive up as (
    select e, e.parent_id, 1 as d from public.entry e where e.namespace_id = p_namespace and e.id = p_id
    union all
    select x, x.parent_id, up.d + 1 from public.entry x join up on x.namespace_id = p_namespace and x.id = up.parent_id where up.d < 100)
  select (up.e).* from up
   where not (up.e).deleted and (up.e).kind = 'note'
     and case when p_project then (up.e).type = 'project' else (up.e).type <> 'todo' end
   order by up.d limit 1
$$;

-- How [[...]] should name an entry: its title when that resolves to it, else its id.
create function private.org_link(p_namespace uuid, p_id text, p_title text) returns text
language sql stable set search_path = '' as $$
  select '[[' || case when p_title !~ '[]|#[\n]' and private.resolve_wikilink(p_namespace, p_title) = p_id then btrim(p_title) else p_id end || ']]'
$$;

create function private.org_keep(p_namespace uuid, p_id text, p_what text) returns void
language sql set search_path = '' as $$
  insert into private.organization_moves (namespace_id, entry_id, what, before)
  select p_namespace, p_id, p_what, to_jsonb(e) - 'fts' from public.entry e where e.namespace_id = p_namespace and e.id = p_id
$$;

-- A dated line in the log of the project above an entry (the log note is made if the project has none).
create function private.org_log(p_namespace uuid, p_from text, p_line text) returns void
language plpgsql set search_path = '' as $$
declare proj public.entry; log_id text;
begin
  proj := private.org_above(p_namespace, p_from, true);
  if proj.id is null then return; end if;
  select id into log_id from public.entry
   where namespace_id = p_namespace and parent_id = proj.id and kind = 'note' and not deleted and data ->> 'subkind' = 'log'
   order by updated_at desc limit 1;
  p_line := to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI') || ' UTC (memr): ' || p_line;
  if log_id is null then
    log_id := 'note:' || private.slug(proj.title || ' log');
    if exists (select 1 from public.entry where namespace_id = p_namespace and id = log_id)
       or exists (select 1 from private.entry_alias where namespace_id = p_namespace and old_id = log_id) then
      log_id := log_id || '-' || left(md5(proj.id || clock_timestamp()::text), 4);
    end if;
    insert into public.entry (namespace_id, id, kind, type, title, body, data, importance, parent_id, source, private_to)
    values (p_namespace, log_id, 'note', 'note', proj.title || ': log', p_line, '{"subkind":"log"}', 5, proj.id, 'from-memr', proj.private_to);
    insert into private.organization_moves (namespace_id, entry_id, what, before) values (p_namespace, log_id, 'log made', null);
  else
    perform private.org_keep(p_namespace, log_id, 'log line');
    update public.entry set body = rtrim(body, E'\n') || E'\n' || p_line where namespace_id = p_namespace and id = log_id;
  end if;
end $$;

-- The lane a memory's words suggest, among the namespace's lanes; else life; else its first lane.
create function private.org_lane(p_namespace uuid, p_text text) returns text
language sql stable set search_path = '' as $$
  select coalesce(
    (select g.lane from (values
        (1, 'band', '\m(band|gig|concert|tour|album|drummer|guitar|bass)\M'),
        (2, 'travel', '\m(trip|travel|vacation|holiday|flight|flew|hotel|visited)\M'),
        (3, 'career', '\m(job|work|career|boss|office|hired|promotion|salary|employer|coworker)\M'),
        (4, 'education', '\m(school|college|university|class|degree|graduated|teacher)\M'),
        (5, 'relationship', '\m(wife|husband|girlfriend|boyfriend|dating|married|wedding|anniversary)\M'),
        (6, 'home', '\m(house|home|apartment|moved|kitchen|yard|garage)\M')) as g(o, lane, re)
      where lower(p_text) ~ g.re
        and exists (select 1 from public.lane l where l.namespace_id = p_namespace and l.key = g.lane)
      order by g.o limit 1),
    (select key from public.lane where namespace_id = p_namespace and key = 'life'),
    (select key from public.lane where namespace_id = p_namespace order by position, key limit 1))
$$;

-- Do it (or, with p_dry, only count). Returns what was done: counts, and anything it could not change, with the reason.
create function private.simpler_organization(p_dry boolean default false) returns jsonb
language plpgsql set search_path = '' as $$
declare
  r record; dest public.entry; v_lane text; yr int; moved int := 0; memories int := 0; skipped jsonb := '[]';
begin
  perform set_config('memr.exempt_quota', 'on', true);
  -- Notes inside to-dos (a note inside such a note moves with it).
  for r in
    select n.namespace_id, n.id, n.title, p.id as todo_id, p.title as todo_title
      from public.entry n join public.entry p on p.namespace_id = n.namespace_id and p.id = n.parent_id
     where not n.deleted and n.kind = 'note' and n.type <> 'todo' and coalesce(n.data ->> 'subkind', '') <> 'log'
       and p.kind = 'note' and p.type = 'todo'
     order by n.namespace_id, n.id
  loop
    moved := moved + 1;
    continue when p_dry;
    begin
      dest := private.org_above(r.namespace_id, r.todo_id, false);
      perform set_config('memr.reason', left(format('notes can''t sit inside to-dos: "%s" moved out of "%s"', r.title, r.todo_title), 300), true);
      perform private.org_keep(r.namespace_id, r.id, 'note moved out of a to-do');
      perform private.org_keep(r.namespace_id, r.todo_id, 'to-do links the note');
      update public.entry set parent_id = dest.id where namespace_id = r.namespace_id and id = r.id;
      update public.entry set body = rtrim(body, E'\n') || E'\n\nNote: ' || private.org_link(r.namespace_id, r.id, r.title)
       where namespace_id = r.namespace_id and id = r.todo_id;
      perform private.org_log(r.namespace_id, r.todo_id, format('Moved the note "%s" out of the to-do "%s" to %s (notes can''t sit inside to-dos); the to-do links to it.',
        r.title, r.todo_title, coalesce('"' || dest.title || '"', 'the top level')));
    exception when others then
      moved := moved - 1;
      skipped := skipped || jsonb_build_object('id', r.id, 'namespace', r.namespace_id, 'why', sqlerrm);
    end;
  end loop;

  -- Memories become events.
  for r in
    select m.* from public.entry m where not m.deleted and m.kind = 'note' and m.type = 'memory' order by m.namespace_id, m.id
  loop
    memories := memories + 1;
    continue when p_dry;
    begin
      v_lane := private.org_lane(r.namespace_id, r.title || ' ' || r.body || ' ' || coalesce(r.data ->> 'tags', ''));
      yr := coalesce(substr(r.start_date, 1, 4)::int, extract(year from r.created_at)::int);
      perform set_config('memr.reason', left(format('memories are events now: "%s" (date to fix)', r.title), 300), true);
      perform private.org_keep(r.namespace_id, r.id, 'memory became an event');
      if r.parent_id is not null then
        perform private.org_keep(r.namespace_id, r.parent_id, 'note links the memory');
      end if;
      update public.entry set kind = 'event', type = v_lane, lane = v_lane,
             start_date = yr::text, start_prec = 'year', end_date = null, end_prec = null, ongoing = false,
             sort_start = make_date(yr, 1, 1), sort_end = make_date(yr, 12, 31), date_status = 'needs_date', parent_id = null,
             data = r.data - 'status' - 'subkind' - 'claimed_by' - 'claimed_at' - 'claimed_seen' - 'due' - 'assignee'
       where namespace_id = r.namespace_id and id = r.id;
      if r.parent_id is not null then
        update public.entry set body = rtrim(body, E'\n') || E'\n\nMemory: ' || private.org_link(r.namespace_id, r.id, r.title)
         where namespace_id = r.namespace_id and id = r.parent_id and kind = 'note';
        perform private.org_log(r.namespace_id, r.parent_id, format('The memory "%s" is an event now (in %s, date to fix); "%s" links to it.',
          r.title, v_lane, (select title from public.entry where namespace_id = r.namespace_id and id = r.parent_id)));
      end if;
    exception when others then
      memories := memories - 1;
      skipped := skipped || jsonb_build_object('id', r.id, 'namespace', r.namespace_id, 'why', sqlerrm);
    end;
  end loop;
  return jsonb_build_object('dry_run', p_dry, 'notes_moved_out_of_todos', moved, 'memories_to_events', memories, 'skipped', skipped);
end $$;

-- Put back what simpler_organization changed (newest first): each recorded row as it was, and made logs deleted. An entry
-- edited since is put back too, so run it soon or not at all.
create function private.undo_simpler_organization() returns int
language plpgsql set search_path = '' as $$
declare m record; n int := 0; b public.entry;
begin
  perform set_config('memr.exempt_quota', 'on', true);
  perform set_config('memr.reason', 'undo the simpler-organization migration', true);
  perform set_config('memr.org_undo', 'on', true);
  for m in select * from private.organization_moves order by n desc loop
    if m.before is null then
      update public.entry set deleted = true where namespace_id = m.namespace_id and id = m.entry_id;
    else
      b := jsonb_populate_record(null::public.entry, m.before);
      update public.entry set kind = b.kind, type = b.type, lane = b.lane, body = b.body, data = b.data,
             start_date = b.start_date, start_prec = b.start_prec, end_date = b.end_date, end_prec = b.end_prec, ongoing = b.ongoing,
             sort_start = b.sort_start, sort_end = b.sort_end, date_status = b.date_status, parent_id = b.parent_id
       where namespace_id = m.namespace_id and id = m.entry_id;
    end if;
    n := n + 1;
  end loop;
  delete from private.organization_moves;
  return n;
end $$;

revoke all on function private.simpler_organization(boolean), private.undo_simpler_organization(),
  private.org_above(uuid, text, boolean), private.org_link(uuid, text, text), private.org_keep(uuid, text, text),
  private.org_log(uuid, text, text), private.org_lane(uuid, text) from public, anon, authenticated;

select private.simpler_organization();
