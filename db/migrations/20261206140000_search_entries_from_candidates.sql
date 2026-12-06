-- Search was slow, and slower with every entry (reported 2026-12-06): the last step of search_entries joined the matching ids
-- back to public.entry, and the planner chose a nested loop that scanned the whole table once per match, running the row-level
-- security check on every row each time: 30 matches over 819 visible entries took 8.4 s in production, enough to hit the 8 s
-- statement timeout. The matches come from `cand` (the entries already checked: not deleted, kind allowed, readable by the
-- caller), so the last step now reads the rows from there: the same rows, found once. 8.4 s became 70 ms on the same data.
-- Nothing else changes: same arguments, same result columns, same ranking, same grants (create or replace keeps them).

create or replace function public.search_entries(p_namespaces uuid[], p_query text, p_kind text DEFAULT NULL::text, p_lane text DEFAULT NULL::text, p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_min_importance integer DEFAULT NULL::integer, p_linked_to text DEFAULT NULL::text, p_limit integer DEFAULT 25, p_query_vec text DEFAULT NULL::text)
returns TABLE(namespace_id uuid, id text, kind text, title text, summary text, lane text, importance smallint, start text, "end" text, ongoing boolean, parent_id text, sensitive boolean, score numeric, match text)
language sql stable security invoker set search_path = '' as $function$
  with q as (
    select t, websearch_to_tsquery('english', t) as tsq,
           '%' || regexp_replace(t, '([\\%_])', '\\\1', 'g') || '%' as pat,
           case when p_query_vec is null then null else p_query_vec::extensions.vector(384) end as qv,
           coalesce((private.setting('embedding.max_distance') #>> '{}')::float8, 0.17) as maxd,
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
  mean as (
    select c.namespace_id, c.id, row_number() over (order by em.vec operator(extensions.<=>) q.qv, c.id) as rn
    from q cross join cand c
    join public.embedding em on em.namespace_id = c.namespace_id and em.entry_id = c.id and em.model = q.model
    where q.qv is not null and em.vec operator(extensions.<=>) q.qv < q.maxd
    order by rn limit 30),
  fused as (
    select coalesce(k.namespace_id, m.namespace_id) as namespace_id, coalesce(k.id, m.id) as id,
           coalesce(1.0 / (60 + k.rn), 0) + coalesce(1.0 / (60 + m.rn), 0) as s,
           case when k.id is not null and m.id is not null then 'both' when k.id is not null then 'keyword' else 'meaning' end as match
    from kw k full join mean m on m.namespace_id = k.namespace_id and m.id = k.id)
  select e.namespace_id, e.id, case when e.kind = 'event' then 'event' else e.type end, e.title, e.summary, e.lane, e.importance,
         e.start_date, e.end_date, e.ongoing, e.parent_id, e.sensitive,
         round((f.s * (1 + 0.02 * (e.importance - 5)))::numeric, 4), f.match
  from fused f join cand e on e.namespace_id = f.namespace_id and e.id = f.id
  order by 13 desc, e.id
  limit least(greatest(coalesce(p_limit, 25), 1), 100)
$function$;
