-- To-do start dates: a to-do may carry data.start (YYYY, YYYY-MM or YYYY-MM-DD), the day it can be started. Until then it
-- is not ready: list_notes with p_ready leaves it out while its start is after today (UTC, as the tools count days; a start
-- of only a year or a month counts from its first day). list_notes also returns the start, as a new last column.
-- Everything else is unchanged.
drop function public.list_notes(uuid, text, text[], text, text, boolean, boolean, int, text, int);
create function public.list_notes(p_namespace uuid, p_kind text, p_status text[] default null, p_tag text default null,
                                  p_assignee text default null, p_ready boolean default false, p_blocked boolean default false,
                                  p_limit int default 25, p_parent text default null, p_offset int default 0)
returns table (id text, kind text, name text, snippet text, status text, due text, assignee text, tags jsonb,
               importance smallint, blocked_by jsonb, updated timestamptz, parent jsonb, claimed jsonb, start text)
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
                'stale', coalesce(s.data ->> 'claimed_seen', s.data ->> 'claimed_at', '') < private.claim_time(now() - private.claim_lease())) end,
         s.data ->> 'start'
  from shown s
  where (p_status is null or s.st = any(p_status))
    and (not coalesce(p_ready, false) or (s.st = 'open' and s.open_blockers = '[]'::jsonb
         and coalesce(s.data ->> 'start', '') <= to_char((now() at time zone 'utc')::date, 'YYYY-MM-DD')))
    and (not coalesce(p_blocked, false) or (s.st = 'open' and s.open_blockers <> '[]'::jsonb))
  order by s.st not in ('open', 'expired', 'in_progress'),
           case s.st when 'in_progress' then 0 when 'expired' then 1 else 2 end,
           coalesce(s.data ->> 'due', case when s.is_event then s.ev_due end) nulls last, s.updated_at desc, s.id
  limit least(greatest(coalesce(p_limit, 25), 1), 5000)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

revoke execute on function public.list_notes(uuid, text, text[], text, text, boolean, boolean, int, text, int) from public, anon;
grant execute on function public.list_notes(uuid, text, text[], text, text, boolean, boolean, int, text, int) to authenticated, service_role;
