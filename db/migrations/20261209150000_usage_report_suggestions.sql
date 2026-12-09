-- Usage report suggestions that match what assistants did (found 2026-12-08 by checking each suggestion against the chats'
-- transcripts; every retitle, unread and hard_to_find suggestion then was wrong):
--
--  * open_project counts as a read of what it serves in full: the service logs the project page, its rules (also those of
--    the projects above), log, decisions and scratch notes for it, not the to-dos and pages it only lists. Notes gain
--    `opened` (how often open_project served them), and unread no longer flags them.
--  * unread skips open to-dos: their titles are their status so they need not be opened. A finished one that keeps
--    coming up is still flagged (its title is stale).
--  * retitle needs evidence of a miss: an empty search, then a search in the same visit that returned the note, then the
--    read (asked, missed, reworded, found), in 2 or more visits (retitle_visits). An empty search followed by an add is a
--    duplicate check, not a miss, and a lone probe or an unrelated read by id after an empty search no longer counts.
--  * hard_to_find counts only searches that returned the note or came back empty, within the visit gap before the read: a
--    parallel chat's searches for other things, and listings without the note, are not attempts to find it.

create or replace function public.usage_report(p_namespace uuid, p_days integer default 30)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with params as (
    select least(greatest(coalesce(p_days, 30), 1), 45) as days,
           5 as promote_reads, 2000 as promote_max_bytes,
           3 as split_reads, 6000 as split_min_bytes,
           3 as merge_visits, 3000 as merge_max_bytes,
           2 as retitle_misses, interval '5 minutes' as miss_window, interval '15 minutes' as visit_gap,
           5 as unread_surfaced, 3 as hard_searches, 2 as hard_visits, 2 as retitle_visits
  ), calls as (
    select c.id, c.at, c.namespace_id, c.tool, c.session_id, c.result_bytes, c.result_count, c.empty_search, c.is_error,
           c.entry_ids, w.words
    from public.tool_calls c cross join params p
    left join public.usage_my_search_words(p_namespace, now() - make_interval(days => p.days)) w on w.id = c.id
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
  ), served as (
    -- open_project hands over the project page, its rules, log, decisions and scratch notes in full: they are read
    select v.visit, v.at, e as eid from visits v, unnest(v.entry_ids) e
    where v.tool = 'open_project' and not v.is_error
  ), surfaced as (
    select e as eid, count(*) as n from visits v, unnest(v.entry_ids) e
    where v.tool = 'search' and not v.is_error group by e
  ), by_note as (
    select r.eid, count(*) as reads, sum(r.result_bytes) as bytes_served, max(r.at) as last_read,
           count(distinct r.visit) as visits
    from reads r group by r.eid
  ), notes as (
    select b.eid as id, e.title as name, e.kind, octet_length(e.body) + octet_length(e.summary) as size,
           b.reads, b.visits, b.bytes_served, b.last_read, coalesce(s.n, 0) as surfaced,
           (select count(*) from served o where o.eid = b.eid) as opened
    from by_note b
    join public.entry e on e.namespace_id = p_namespace and e.id = b.eid and not e.deleted
    left join surfaced s on s.eid = b.eid
  ), missed as (
    -- each read that came within the window after an empty search in its visit, with the words of those searches (yours only)
    -- and a later search in the same visit returned the note before it was read (asked, missed, reworded, found); an
    -- empty search followed by an add is a check for duplicates, not a miss
    select r.eid, r.visit, r.at, m.words from reads r
    join visits m on m.visit = r.visit and m.tool = 'search' and m.empty_search
                 and m.at <= r.at and r.at - m.at <= (select miss_window from params)
    where exists (select 1 from visits f where f.visit = r.visit and f.tool = 'search' and not f.empty_search
                    and f.at >= m.at and f.at <= r.at and r.eid = any(f.entry_ids))
      and not exists (select 1 from visits a where a.visit = m.visit and a.tool = 'add' and a.at >= m.at
                        and a.at - m.at <= (select miss_window from params))
  ), misses as (
    select x.eid, count(distinct (x.visit, x.at)) as n, count(distinct x.visit) as visits,
           coalesce((select jsonb_agg(w.words order by w.k desc, w.words) from (
               select y.words, count(*) as k from missed y where y.eid = x.eid and y.words is not null
               group by y.words order by count(*) desc, y.words limit 5) w), '[]'::jsonb) as words
    from missed x group by x.eid
  ), unread as (
    select s.eid as id, e.title as name, s.n as surfaced, e.type = 'todo' as todo from surfaced s
    join public.entry e on e.namespace_id = p_namespace and e.id = s.eid and not e.deleted
    where not exists (select 1 from reads r where r.eid = s.eid) and not exists (select 1 from served o where o.eid = s.eid)
      and (e.type <> 'todo' or coalesce(e.data ->> 'status', 'open') in ('done', 'archived'))
  ), hunts as (
    -- for each note read in a visit: how many searches that visit made before its first read there
    -- only searches that returned the note or found nothing count as looking for it (other chats in the same visit, and
    -- listings that did not include it, were after something else), and only in the visit gap before the read
    select f.eid, f.visit, (select count(*) from visits s where s.visit = f.visit and s.tool = 'search' and s.at <= f.first_at
                              and f.first_at - s.at <= (select visit_gap from params)
                              and (s.empty_search or f.eid = any(s.entry_ids))) as searches
    from (select eid, visit, min(at) as first_at from reads group by eid, visit) f
  ), hard as (
    select h.eid, count(*) as visits, round(avg(h.searches), 1) as avg_searches from hunts h, params p
    where h.searches >= p.hard_searches group by h.eid
  ), pairs as (
    select least(a.eid, b.eid) as a, greatest(a.eid, b.eid) as b, count(distinct a.visit) as visits
    from reads a join reads b on a.visit = b.visit and a.eid < b.eid group by 1, 2
  ), suggestions as (
    select 'promote' as action, jsonb_build_array(n.id) as ids, jsonb_build_array(n.name) as names, '[]'::jsonb as words,
           format('read %s times in %s visit%s and only %s bytes: keep it in the core note set', n.reads, n.visits, case when n.visits = 1 then '' else 's' end, n.size) as reason, n.reads as weight
    from notes n, params p where n.reads >= p.promote_reads and n.size <= p.promote_max_bytes
    union all
    select 'split', jsonb_build_array(n.id), jsonb_build_array(n.name), '[]'::jsonb,
           format('%s bytes, read %s times (%s bytes served): each read pays for the whole note', n.size, n.reads, n.bytes_served), n.bytes_served
    from notes n, params p where n.reads >= p.split_reads and n.size >= p.split_min_bytes
    union all
    select 'merge', jsonb_build_array(a.id, b.id), jsonb_build_array(a.name, b.name), '[]'::jsonb,
           format('read together in %s visits and both are small (%s and %s bytes)', p.visits, a.size, b.size), p.visits::bigint
    from pairs p cross join params q
    join notes a on a.id = p.a join notes b on b.id = p.b
    where p.visits >= q.merge_visits and a.size <= q.merge_max_bytes and b.size <= q.merge_max_bytes
    union all
    select 'retitle', jsonb_build_array(n.id), jsonb_build_array(n.name), m.words,
           case when jsonb_array_length(m.words) > 0
             then format('read %s times right after a search for %s found nothing: use those words in its title or summary', m.n,
                         (select string_agg(format('"%s"', w), ', ') from jsonb_array_elements_text(m.words) w))
             else format('read %s times right after an empty search: its title or wording does not match what is asked', m.n) end,
           m.n::bigint
    from misses m join notes n on n.id = m.eid, params p where m.n >= p.retitle_misses and m.visits >= p.retitle_visits
    union all
    select 'hard_to_find', jsonb_build_array(n.id), jsonb_build_array(n.name), '[]'::jsonb,
           format('took %s searches on average before it was read, in %s visits: give it the words it is looked for by, or link it from a note read first', h.avg_searches, h.visits), h.visits::bigint
    from hard h join notes n on n.id = h.eid, params p where h.visits >= p.hard_visits
    union all
    select 'unread', jsonb_build_array(u.id), jsonb_build_array(u.name), '[]'::jsonb,
           case when u.todo then format('a finished to-do that came up in %s searches: archive it, or rename it so the title says it is done', u.surfaced) else format('came up in %s searches and was never opened: its title or summary does not say what it holds, or it is not needed', u.surfaced) end, u.surfaced
    from unread u, params p where u.surfaced >= p.unread_surfaced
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
        'recent', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('at', x.at, 'visit', x.visit, 'words', x.words)) order by x.at desc)
                     from (select at, visit, words from visits where empty_search order by at desc limit 10) x), '[]'::jsonb)),
    'visits', coalesce((select jsonb_agg(to_jsonb(x) order by x.last_at desc)
                from (select * from per_visit order by last_at desc limit 50) x), '[]'::jsonb),
    'suggestions', coalesce((select jsonb_agg(jsonb_build_object('action', s.action, 'ids', s.ids, 'names', s.names, 'words', s.words, 'reason', s.reason)
                     order by case s.action when 'retitle' then 1 when 'hard_to_find' then 2 when 'unread' then 3 when 'promote' then 4
                                            when 'split' then 5 else 6 end, s.weight desc)
                from (select x.*, row_number() over (partition by x.action order by x.weight desc) as rn from suggestions x) s
                where s.rn <= 10), '[]'::jsonb),
    'thresholds', (select to_jsonb(p) - 'days' from params p),
    'keeps_words', true
  )
$$;
