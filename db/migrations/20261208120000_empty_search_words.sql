-- Empty-search words and a 45-day log (Kyle, 2026-12-08): the usage log keeps what a search looked for when it found nothing, so
-- the report can say which words a note is missing instead of only that a search missed (replaces "no query text" for empty
-- searches only); and the log is kept for 45 days.
--
--  * Retention: a row older than 45 days is deleted, words and all. Logging a call purges the oldest expired rows of every
--    namespace, at most 500 at a time (skipping rows another call is already deleting), so the log trims itself wherever
--    the service runs, with no scheduler. usage_report looks back at most 45 days.
--  * search_words: the query of a search that came back empty, at most 200 characters; null for every other call (a search
--    that found something keeps no words, nor does a search with only filters). words_by is the member who searched.
--  * Words are as private as a note: a member sees only their own. Members keep reading the rest of the log (ids, counts,
--    sizes) as before, but not these two columns; usage_my_search_words hands each caller their own words.
--  * record_tool_call gains p_words (a new signature; the old one stays and records no words).
--  * usage_report: retitle suggestions carry the words searched before the read; empty searches list theirs; two new
--    suggestions need no words:
--      hard_to_find  read after 3 or more searches in the same visit, in 2 or more visits: it is found, slowly
--      unread        returned by 5 or more searches and never read: its title or summary does not say what it holds
--    Suggestions gain a words list (empty when there are none) and the report says keeps_words.

alter table public.tool_calls
  add column search_words text check (length(search_words) <= 200),
  add column words_by uuid,
  add constraint tool_calls_words_only_when_empty check (search_words is null or (empty_search and words_by is not null));

create index tool_calls_at on public.tool_calls (at);

-- Delete up to 500 rows older than 45 days, oldest first. Only the logging functions call it.
create function public.purge_tool_calls()
returns void language sql security definer set search_path = '' as $$
  delete from public.tool_calls where id in (
    select id from public.tool_calls where at < now() - interval '45 days' order by at limit 500 for update skip locked)
$$;

revoke execute on function public.purge_tool_calls() from public, anon, authenticated;

-- every column but the words stays readable by members (row-level security still limits the rows)
revoke select on public.tool_calls from authenticated;
grant select (id, at, namespace_id, tool, session_id, result_bytes, result_count, empty_search, is_error, entry_ids)
  on public.tool_calls to authenticated;

create function public.record_tool_call(p_namespace uuid, p_tool text, p_session text, p_bytes integer, p_count integer,
                                        p_empty boolean, p_error boolean, p_ids text[], p_words text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  -- words only with an empty search by a signed-in member (no one to show them to otherwise)
  w text := case when coalesce(p_empty, false) and auth.uid() is not null then nullif(btrim(left(coalesce(p_words, ''), 200)), '') end;
begin
  if not private.can_read(p_namespace) then return; end if;
  insert into public.tool_calls (namespace_id, tool, session_id, result_bytes, result_count, empty_search, is_error, entry_ids,
                                 search_words, words_by)
  values (p_namespace, left(p_tool, 64), nullif(left(p_session, 128), ''), greatest(p_bytes, 0), greatest(p_count, 0),
          coalesce(p_empty, false), coalesce(p_error, false), coalesce(p_ids[1:200], '{}'),
          w, case when w is not null then auth.uid() end);
  perform public.purge_tool_calls();
end $$;

revoke execute on function public.record_tool_call(uuid, text, text, integer, integer, boolean, boolean, text[], text) from public, anon;
grant execute on function public.record_tool_call(uuid, text, text, integer, integer, boolean, boolean, text[], text) to authenticated;

-- The old signature (no words) purges too, for a caller that has not moved to the new one.
create or replace function public.record_tool_call(p_namespace uuid, p_tool text, p_session text, p_bytes integer, p_count integer,
                                                   p_empty boolean, p_error boolean, p_ids text[])
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.record_tool_call(p_namespace, p_tool, p_session, p_bytes, p_count, p_empty, p_error, p_ids, null);
end $$;

-- The caller's own empty-search words in a namespace they belong to, since a time: the only way the words are read.
create function public.usage_my_search_words(p_namespace uuid, p_since timestamptz)
returns table (id bigint, words text) language sql stable security definer set search_path = '' as $$
  select c.id, c.search_words from public.tool_calls c
  where c.namespace_id = p_namespace and c.at >= p_since and c.search_words is not null
    and c.words_by = auth.uid() and private.can_read(p_namespace)
$$;

revoke execute on function public.usage_my_search_words(uuid, timestamptz) from public, anon;
grant execute on function public.usage_my_search_words(uuid, timestamptz) to authenticated;

create or replace function public.usage_report(p_namespace uuid, p_days integer default 30)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with params as (
    select least(greatest(coalesce(p_days, 30), 1), 45) as days,
           5 as promote_reads, 2000 as promote_max_bytes,
           3 as split_reads, 6000 as split_min_bytes,
           3 as merge_visits, 3000 as merge_max_bytes,
           2 as retitle_misses, interval '5 minutes' as miss_window, interval '15 minutes' as visit_gap,
           5 as unread_surfaced, 3 as hard_searches, 2 as hard_visits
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
  ), missed as (
    -- each read that came within the window after an empty search in its visit, with the words of those searches (yours only)
    select r.eid, r.visit, r.at, m.words from reads r
    join visits m on m.visit = r.visit and m.tool = 'search' and m.empty_search
                 and m.at <= r.at and r.at - m.at <= (select miss_window from params)
  ), misses as (
    select x.eid, count(distinct (x.visit, x.at)) as n,
           coalesce((select jsonb_agg(w.words order by w.k desc, w.words) from (
               select y.words, count(*) as k from missed y where y.eid = x.eid and y.words is not null
               group by y.words order by count(*) desc, y.words limit 5) w), '[]'::jsonb) as words
    from missed x group by x.eid
  ), unread as (
    select s.eid as id, e.title as name, s.n as surfaced from surfaced s
    join public.entry e on e.namespace_id = p_namespace and e.id = s.eid and not e.deleted
    where not exists (select 1 from reads r where r.eid = s.eid)
  ), hunts as (
    -- for each note read in a visit: how many searches that visit made before its first read there
    select f.eid, f.visit, (select count(*) from visits s where s.visit = f.visit and s.tool = 'search' and s.at <= f.first_at) as searches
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
    from misses m join notes n on n.id = m.eid, params p where m.n >= p.retitle_misses
    union all
    select 'hard_to_find', jsonb_build_array(n.id), jsonb_build_array(n.name), '[]'::jsonb,
           format('took %s searches on average before it was read, in %s visits: give it the words it is looked for by, or link it from a note read first', h.avg_searches, h.visits), h.visits::bigint
    from hard h join notes n on n.id = h.eid, params p where h.visits >= p.hard_visits
    union all
    select 'unread', jsonb_build_array(u.id), jsonb_build_array(u.name), '[]'::jsonb,
           format('came up in %s searches and was never opened: its title or summary does not say what it holds, or it is not needed', u.surfaced), u.surfaced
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
