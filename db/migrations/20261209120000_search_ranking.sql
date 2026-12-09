-- Search ranking (found 2026-12-08): two faults in how search_entries fuses keyword and meaning matches.
--
--  1. A meaning-only match could come before the entry holding the very word searched for. Both lists were fused with equal
--     weight (1 / (60 + rank)), so the first meaning match tied the first keyword match, and importance then broke the tie:
--     an unrelated "Born" (importance 10, short text that sits near every query) beat an exact keyword hit (a to-do, which
--     has no vector and so can only be found by keyword). Now a meaning-only match counts half: half of the best meaning
--     score (0.5 / 61, times at most 1.10 for importance) stays below the lowest keyword score (1 / 90, times at least
--     0.92), so every entry the keyword search found ranks above every entry found only by meaning. An entry found both
--     ways still gets both terms, so meaning still orders the keyword hits among themselves.
--
--  2. A query that means nothing ("xyzzy") stopped finding nothing as data grew. With gte-small an unrelated text sits at a
--     cosine distance of about 0.20 to 0.25 from any query, so with enough entries one falls under the fixed limit
--     (embedding.max_distance, 0.17) by chance. A real match stands out from the rest (the right answer at 0.10 to 0.15
--     while the query's median distance to the namespace is 0.23 to 0.26); a chance one does not (0.20 against 0.23).
--     So a meaning match must now also be at least embedding.min_gap (0.05) closer than the query's median distance to
--     the entries searched. With fewer than embedding.gap_min_entries (20) vectors to compare there is no crowd to measure,
--     and the fixed limit alone decides, as before.
--
-- Same arguments, same result columns (create or replace keeps the grants). Keyword-only results score as before.

insert into private.settings (key, value, description) values
  ('embedding.min_gap', '0.05', 'A meaning match must be at least this much closer (cosine distance) than the query''s median distance to the entries searched; drops chance matches for queries that mean nothing'),
  ('embedding.gap_min_entries', '20', 'Fewer vectors than this among the entries searched: no median to compare with, embedding.max_distance alone decides')
on conflict (key) do nothing;

create or replace function public.search_entries(p_namespaces uuid[], p_query text, p_kind text DEFAULT NULL::text, p_lane text DEFAULT NULL::text, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_min_importance integer DEFAULT NULL::integer, p_linked_to text DEFAULT NULL::text, p_limit integer DEFAULT 25, p_query_vec text DEFAULT NULL::text)
returns TABLE(namespace_id uuid, id text, kind text, title text, summary text, lane text, importance smallint, start text, "end" text, ongoing boolean, parent_id text, sensitive boolean, score numeric, match text)
language sql stable security invoker set search_path = '' as $function$
  with q as (
    select t, websearch_to_tsquery('english', t) as tsq,
           '%' || regexp_replace(t, '([\\%_])', '\\\1', 'g') || '%' as pat,
           case when p_query_vec is null then null else p_query_vec::extensions.vector(384) end as qv,
           coalesce((private.setting('embedding.max_distance') #>> '{}')::float8, 0.17) as maxd,
           coalesce((private.setting('embedding.min_gap') #>> '{}')::float8, 0.05) as gap,
           coalesce((private.setting('embedding.gap_min_entries') #>> '{}')::int, 20) as gap_n,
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
  dist as materialized (
    select c.namespace_id, c.id, em.vec operator(extensions.<=>) q.qv as d
    from q cross join cand c
    join public.embedding em on em.namespace_id = c.namespace_id and em.entry_id = c.id and em.model = q.model
    where q.qv is not null),
  crowd as (
    select count(*) as n, percentile_cont(0.5) within group (order by d) as median from dist),
  mean as (
    select x.namespace_id, x.id, row_number() over (order by x.d, x.id) as rn
    from dist x, q, crowd
    where x.d < q.maxd and (crowd.n < q.gap_n or x.d <= crowd.median - q.gap)
    order by rn limit 30),
  fused as (
    select coalesce(k.namespace_id, m.namespace_id) as namespace_id, coalesce(k.id, m.id) as id,
           case when k.id is not null then 1.0 / (60 + k.rn) + coalesce(1.0 / (60 + m.rn), 0)
                else 0.5 / (60 + m.rn) end as s,
           case when k.id is not null and m.id is not null then 'both' when k.id is not null then 'keyword' else 'meaning' end as match
    from kw k full join mean m on m.namespace_id = k.namespace_id and m.id = k.id)
  select e.namespace_id, e.id, case when e.kind = 'event' then 'event' else e.type end, e.title, e.summary, e.lane, e.importance,
         e.start_date, e.end_date, e.ongoing, e.parent_id, e.sensitive,
         round((f.s * (1 + 0.02 * (e.importance - 5)))::numeric, 4), f.match
  from fused f join cand e on e.namespace_id = f.namespace_id and e.id = f.id
  order by 13 desc, e.id
  limit least(greatest(coalesce(p_limit, 25), 1), 100)
$function$;
