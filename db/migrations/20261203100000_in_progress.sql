-- "In progress" to-dos (Kyle, 2026-12-03): two assistants can chip away at the same list without picking the same task.
--
--  * A to-do's status gains a value: open | in_progress | done | archived. An in-progress to-do also carries data.claimed_by
--    (who is on it, e.g. claude-1) and data.claimed_at (UTC ISO time). Both are cleared when it goes back to open or on to
--    done or archived.
--  * claim_todo is the only way in: one atomic compare-and-set under a row lock. Of two simultaneous claims exactly one wins;
--    the other is told who holds it. It refuses a to-do that is not open or still has an unfinished blocker.
--  * An in-progress to-do is not "ready" (nobody else should start it) and, being unfinished, still blocks whatever waits on it.
--  * Watchdog: a claim is a lease of 6 hours. The holder renews it by calling claim_todo again (data.claimed_seen); a claim
--    nobody renewed for 6 hours is stale (list_notes: claimed.stale), meaning the assistant most likely died. Nothing runs in
--    the background: a stale claim stays put, flagged, until a person releases it or another assistant claims it, which
--    takes it over (and says whose it was). A live claim can never be taken.
--  * Claiming and releasing are status flips: they stay out of the monthly write count, like open <-> done.

create or replace function private.status_only_change(o public.entry, n public.entry) returns boolean
language sql immutable set search_path = '' as $$
  select (to_jsonb(o) - 'fts' - 'updated_at' - 'updated_by' - 'data') = (to_jsonb(n) - 'fts' - 'updated_at' - 'updated_by' - 'data')
     and (o.data - 'status' - 'claimed_by' - 'claimed_at' - 'claimed_seen') = (n.data - 'status' - 'claimed_by' - 'claimed_at' - 'claimed_seen')
$$;

-- The lease: how long a claim lives without being renewed.
create function private.claim_lease() returns interval language sql immutable set search_path = '' as $$ select interval '6 hours' $$;
-- UTC ISO text of a moment, the format claims are stored in (so they compare as text).
create function private.claim_time(t timestamptz) returns text language sql immutable set search_path = '' as $$
  select to_char(t at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
$$;

-- list_notes: as before, plus `claimed` ({by, at, seen, stale}, only for an in-progress to-do); in_progress is a status of its own,
-- an unfinished blocker is open or in progress, and ready means open (so not already taken) with nothing in the way.
drop function public.list_notes(uuid, text, text[], text, text, boolean, boolean, int, text);
create function public.list_notes(p_namespace uuid, p_kind text, p_status text[] default null, p_tag text default null,
                                  p_assignee text default null, p_ready boolean default false, p_blocked boolean default false,
                                  p_limit int default 25, p_parent text default null)
returns table (id text, kind text, name text, snippet text, status text, due text, assignee text, tags jsonb,
               importance smallint, blocked_by jsonb, updated timestamptz, parent jsonb, claimed jsonb)
language sql stable security invoker set search_path = '' as $$
  with base as (
    select e.*, b.open_blockers, p.parent as parent_json,
           coalesce(e.data ->> 'status', 'open') as raw_status,
           p.is_event, p.ev_due, p.ev_last
    from public.entry e
    cross join lateral (
      select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.title) order by t.title), '[]'::jsonb) as open_blockers
      from public.link l join public.entry t on t.namespace_id = l.to_namespace_id and t.id = l.to_id
      where l.namespace_id = e.namespace_id and l.from_id = e.id and l.role = 'blocked_by'
        and not t.deleted and coalesce(t.data ->> 'status', 'open') in ('open', 'in_progress')) b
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
         s.importance, s.open_blockers, s.updated_at, s.parent_json,
         case when s.st = 'in_progress' then jsonb_build_object('by', s.data ->> 'claimed_by', 'at', s.data ->> 'claimed_at',
                'seen', coalesce(s.data ->> 'claimed_seen', s.data ->> 'claimed_at'),
                'stale', coalesce(s.data ->> 'claimed_seen', s.data ->> 'claimed_at', '') < private.claim_time(now() - private.claim_lease())) end
  from shown s
  where (p_status is null or s.st = any(p_status))
    and (not coalesce(p_ready, false) or (s.st = 'open' and s.open_blockers = '[]'::jsonb))
    and (not coalesce(p_blocked, false) or (s.st = 'open' and s.open_blockers <> '[]'::jsonb))
  order by s.st not in ('open', 'expired', 'in_progress'),
           case s.st when 'in_progress' then 0 when 'expired' then 1 else 2 end,
           coalesce(s.data ->> 'due', case when s.is_event then s.ev_due end) nulls last, s.updated_at desc, s.id
  limit least(greatest(coalesce(p_limit, 25), 1), 100)
$$;

revoke execute on function public.list_notes(uuid, text, text[], text, text, boolean, boolean, int, text) from public, anon;
grant execute on function public.list_notes(uuid, text, text[], text, text, boolean, boolean, int, text) to authenticated;

-- claim_todo: take an open to-do for one assistant, atomically. Returns
--   {claimed: true, change, by, at}                        it is yours now
--   {claimed: true, change, by, at, took_over_from, since} it was a stale claim of someone else, now yours
--   {claimed: true, already_yours: true, by, at}           you already hold it; this renews the lease
--   {claimed: false, reason: 'in_progress', held_by, since} somebody else has it
--   {claimed: false, reason: 'blocked', blocked_by: [...]}  something it waits on is not finished
--   {claimed: false, reason: 'done' | 'archived'}           it is finished
-- and raises for an unknown to-do or one the caller may not edit. The row lock makes two simultaneous claims take turns:
-- the second one sees the first one's claim.
create function public.claim_todo(p_namespace uuid, p_id text, p_by text default null, p_reason text default null) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  r public.entry;
  v_by text := left(lower(btrim(coalesce(nullif(btrim(p_by), ''), 'assistant'))), 60);
  st text;
  v_blockers jsonb;
  v_at text := private.claim_time(now());
  v_old text;
  v_since text;
  mark bigint;
  first_change bigint;
begin
  select * into r from public.entry
  where namespace_id = p_namespace and id = p_id and kind = 'note' and type = 'todo' and not deleted
  for update;
  if not found then raise exception 'unknown to-do "%"', p_id; end if;

  st := coalesce(r.data ->> 'status', 'open');
  if st = 'in_progress' then
    if lower(coalesce(r.data ->> 'claimed_by', '')) = v_by then
      -- Renew the lease (at most every ten minutes, so a polling assistant does not fill the history).
      if coalesce(r.data ->> 'claimed_seen', r.data ->> 'claimed_at', '') < private.claim_time(now() - interval '10 minutes') then
        update public.entry set data = data || jsonb_build_object('claimed_seen', v_at)
         where namespace_id = p_namespace and id = p_id;
        if not found then raise exception 'you cannot edit to-do "%"', p_id; end if;
      end if;
      return jsonb_build_object('claimed', true, 'already_yours', true, 'by', v_by, 'at', r.data ->> 'claimed_at');
    end if;
    if coalesce(r.data ->> 'claimed_seen', r.data ->> 'claimed_at', '') >= private.claim_time(now() - private.claim_lease()) then
      return jsonb_build_object('claimed', false, 'reason', 'in_progress',
                                'held_by', r.data ->> 'claimed_by', 'since', r.data ->> 'claimed_at');
    end if;
    v_old := r.data ->> 'claimed_by';       -- a lapsed lease: take it over
    v_since := r.data ->> 'claimed_at';
  elsif st <> 'open' then
    return jsonb_build_object('claimed', false, 'reason', st);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.title) order by t.title), '[]'::jsonb) into v_blockers
  from public.link l join public.entry t on t.namespace_id = l.to_namespace_id and t.id = l.to_id
  where l.namespace_id = p_namespace and l.from_id = p_id and l.role = 'blocked_by'
    and not t.deleted and coalesce(t.data ->> 'status', 'open') in ('open', 'in_progress');
  if v_blockers <> '[]'::jsonb then
    return jsonb_build_object('claimed', false, 'reason', 'blocked', 'blocked_by', v_blockers);
  end if;

  if p_reason is not null then perform set_config('memr.reason', p_reason, true); end if;
  select coalesce(max(h.id), 0) into mark from public.history h where h.namespace_id = p_namespace;
  update public.entry
     set data = (data - 'claimed_seen') || jsonb_build_object('status', 'in_progress', 'claimed_by', v_by, 'claimed_at', v_at)
   where namespace_id = p_namespace and id = p_id;
  if not found then raise exception 'you cannot edit to-do "%"', p_id; end if;

  select min(h.id) into first_change from public.history h
  where h.namespace_id = p_namespace and h.id > mark
    and (h.batch_id = 'tx-' || txid_current()::text or h.batch_id = current_setting('memr.batch', true));
  return jsonb_build_object('claimed', true, 'change', first_change, 'by', v_by, 'at', v_at)
         || case when v_old is not null then jsonb_build_object('took_over_from', v_old, 'since', v_since) else '{}'::jsonb end;
end $$;

revoke execute on function public.claim_todo(uuid, text, text, text) from public, anon;
grant execute on function public.claim_todo(uuid, text, text, text) to authenticated;
