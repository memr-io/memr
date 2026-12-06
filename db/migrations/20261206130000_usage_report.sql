-- Usage report (Kyle, 2026-12-05): what the tool_calls log says about how notes are found, and what to do about it.
--
--  * usage_report(namespace, days) is read-only and runs as the caller, so it shows only what the caller may see (a member of
--    the namespace; private entries of others stay hidden). Names and sizes are looked up from the entries when the report is
--    made: the log itself holds only ids, counts and sizes.
--  * A "visit" is one assistant working session: calls that carry the client's session id are grouped by it; the rest are cut
--    into visits wherever 15 minutes pass with no call.
--  * A read is a successful `get` of one entry. Searches that returned entries "surface" them without reading them.
--  * Suggestions are rules over those numbers (thresholds are returned with the report):
--      promote  a small note (<= 2000 bytes) read 5 or more times: keep it in the always-read core
--      split    a big note (>= 6000 bytes) read 3 or more times: each read pays for the whole note
--      merge    two small notes (<= 3000 bytes) read in the same visit 3 or more times
--      retitle  a note read within 5 minutes after an empty search, twice or more: its title or words do not match what is asked
--    At most 10 per action, strongest first. The log has no search words (on purpose), so a suggestion says that searches missed, not what they looked for.

create function public.usage_report(p_namespace uuid, p_days integer default 30)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with params as (
    select least(greatest(coalesce(p_days, 30), 1), 365) as days,
           5 as promote_reads, 2000 as promote_max_bytes,
           3 as split_reads, 6000 as split_min_bytes,
           3 as merge_visits, 3000 as merge_max_bytes,
           2 as retitle_misses, interval '5 minutes' as miss_window, interval '15 minutes' as visit_gap
  ), calls as (
    select c.* from public.tool_calls c, params p
    where c.namespace_id = p_namespace and c.at >= now() - make_interval(days => p.days)
  ), cut as (
    select c.*, case when c.session_id is null and (
             lag(c.at) over (partition by c.session_id is null order by c.at, c.id) is null
             or c.at - lag(c.at) over (partition by c.session_id is null order by c.at, c.id) > (select visit_gap from params)
           ) then 1 else 0 end as starts
    from calls c
  ), visits as (
    select c.*, coalesce(c.session_id, 'visit-' || sum(c.starts) over (order by c.at, c.id)) as visit from cut c
  ), reads as (
    select v.visit, v.at, v.entry_ids[1] as eid, v.result_bytes
    from visits v where v.tool = 'get' and not v.is_error and cardinality(v.entry_ids) >= 1
  ), surfaced as (
    select e as eid, count(*) as n from visits v, unnest(v.entry_ids) e
    where v.tool = 'search' and not v.is_error group by e
  ), by_note as (
    select r.eid, count(*) as reads, sum(r.result_bytes) as bytes_served, max(r.at) as last_read,
           count(distinct r.visit) as visits
    from reads r group by r.eid
  ), notes as (
    select b.eid as id, e.title as name, e.kind, octet_length(e.body) + octet_length(e.summary) as size,
           b.reads, b.visits, b.bytes_served, b.last_read, coalesce(s.n, 0) as surfaced
    from by_note b
    join public.entry e on e.namespace_id = p_namespace and e.id = b.eid and not e.deleted
    left join surfaced s on s.eid = b.eid
  ), misses as (
    select r.eid, count(*) as n from reads r
    where exists (select 1 from visits m where m.visit = r.visit and m.tool = 'search' and m.empty_search
                    and m.at <= r.at and r.at - m.at <= (select miss_window from params))
    group by r.eid
  ), pairs as (
    select least(a.eid, b.eid) as a, greatest(a.eid, b.eid) as b, count(distinct a.visit) as visits
    from reads a join reads b on a.visit = b.visit and a.eid < b.eid group by 1, 2
  ), suggestions as (
    select 'promote' as action, jsonb_build_array(n.id) as ids, jsonb_build_array(n.name) as names,
           format('read %s times in %s visit%s and only %s bytes: keep it in the core note set', n.reads, n.visits, case when n.visits = 1 then '' else 's' end, n.size) as reason, n.reads as weight
    from notes n, params p where n.reads >= p.promote_reads and n.size <= p.promote_max_bytes
    union all
    select 'split', jsonb_build_array(n.id), jsonb_build_array(n.name),
           format('%s bytes, read %s times (%s bytes served): each read pays for the whole note', n.size, n.reads, n.bytes_served), n.bytes_served
    from notes n, params p where n.reads >= p.split_reads and n.size >= p.split_min_bytes
    union all
    select 'merge', jsonb_build_array(a.id, b.id), jsonb_build_array(a.name, b.name),
           format('read together in %s visits and both are small (%s and %s bytes)', p.visits, a.size, b.size), p.visits::bigint
    from pairs p cross join params q
    join notes a on a.id = p.a join notes b on b.id = p.b
    where p.visits >= q.merge_visits and a.size <= q.merge_max_bytes and b.size <= q.merge_max_bytes
    union all
    select 'retitle', jsonb_build_array(n.id), jsonb_build_array(n.name),
           format('read %s times right after an empty search: its title or wording does not match what is asked', m.n), m.n::bigint
    from misses m join notes n on n.id = m.eid, params p where m.n >= p.retitle_misses
  ), per_visit as (
    select v.visit, count(*) as calls, sum(v.result_bytes) as bytes,
           count(*) filter (where v.tool = 'search') as searches, count(*) filter (where v.empty_search) as empty_searches,
           count(*) filter (where v.tool = 'get' and not v.is_error) as reads,
           count(distinct v.entry_ids[1]) filter (where v.tool = 'get' and not v.is_error) as notes_read,
           min(v.at) as first_at, max(v.at) as last_at, bool_or(v.session_id is not null) as client_session
    from visits v group by v.visit
  ), totals as (
    select count(*) as calls, coalesce(sum(result_bytes), 0) as bytes,
           count(*) filter (where tool = 'search') as searches, count(*) filter (where empty_search) as empty_searches,
           count(*) filter (where is_error) as errors
    from calls
  )
  select jsonb_build_object(
    'days', (select days from params),
    'since', now() - make_interval(days => (select days from params)),
    'totals', (select jsonb_build_object('calls', calls, 'bytes', bytes, 'searches', searches, 'empty_searches', empty_searches,
                 'errors', errors, 'visits', (select count(*) from per_visit),
                 'calls_per_visit', (select round(avg(calls), 1) from per_visit)) from totals),
    'notes', coalesce((select jsonb_agg(to_jsonb(x) order by x.reads desc, x.bytes_served desc)
                from (select * from notes order by reads desc, bytes_served desc limit 50) x), '[]'::jsonb),
    'empty_searches', jsonb_build_object(
        'count', (select empty_searches from totals), 'of_searches', (select searches from totals),
        'recent', coalesce((select jsonb_agg(jsonb_build_object('at', x.at, 'visit', x.visit) order by x.at desc)
                     from (select at, visit from visits where empty_search order by at desc limit 10) x), '[]'::jsonb)),
    'visits', coalesce((select jsonb_agg(to_jsonb(x) order by x.last_at desc)
                from (select * from per_visit order by last_at desc limit 50) x), '[]'::jsonb),
    'suggestions', coalesce((select jsonb_agg(jsonb_build_object('action', s.action, 'ids', s.ids, 'names', s.names, 'reason', s.reason)
                     order by case s.action when 'retitle' then 1 when 'promote' then 2 when 'split' then 3 else 4 end, s.weight desc)
                from (select x.*, row_number() over (partition by x.action order by x.weight desc) as rn from suggestions x) s
                where s.rn <= 10), '[]'::jsonb),
    'thresholds', (select to_jsonb(p) - 'days' from params p)
  )
$$;

revoke execute on function public.usage_report(uuid, integer) from public, anon;
grant execute on function public.usage_report(uuid, integer) to authenticated;
