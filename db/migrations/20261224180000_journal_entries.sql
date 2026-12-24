-- Journal entries: events at importance 0, for the mundane daily history a person wants kept but not in the way. They are
-- hidden by default, not removed; raising the importance makes one an ordinary event.
--   * importance may be 0, for events only (notes keep 1 to 10).
--   * search_entries leaves them out unless p_min_importance is 0, or p_kind is 'journal' (then only they are searched).
--     The callers decide when to pass 0 (a question about a day or a week).
--   * backlinks leaves them out, so a daily mention does not push the other entries off a person's page.
--   * They get no vector for meaning search. Raising the importance queues one (the entry becomes embeddable), and
--     lowering it to 0 drops the one it had: the existing triggers on entry do both.

alter table public.entry drop constraint entry_importance_check;
alter table public.entry add constraint entry_importance_check
  check (importance between 0 and 10 and (importance > 0 or kind = 'event'));

create or replace function private.embeddable(e public.entry) returns boolean
language sql stable security definer set search_path = '' as $$
  select not e.deleted
     and coalesce((private.namespace_setting(e.namespace_id, 'embeddings') #>> '{}')::boolean, true)
     and case when jsonb_typeof(e.data -> 'embed') = 'boolean' then (e.data ->> 'embed')::boolean
              else (e.kind = 'event' and e.importance > 0) or (e.kind = 'note' and e.type not in ('todo', 'scratch')) end
$$;

create or replace function public.backlinks(p_namespace uuid, p_id text, p_limit integer default 50) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'kind', x.kind, 'title', x.title) order by x.updated_at desc, x.id), '[]'::jsonb)
  from (select e.id, case when e.kind = 'event' then 'event' else e.type end as kind, e.title, e.updated_at
        from public.link l join public.entry e on e.namespace_id = l.namespace_id and e.id = l.from_id
        where l.to_namespace_id = p_namespace and l.to_id = p_id and l.role = 'mention' and not e.deleted and e.importance > 0
        order by e.updated_at desc, e.id limit greatest(p_limit, 1)) x
$$;

-- As in 20261209120000_search_ranking.sql, but for the journal line in cand.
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
      and (p_kind is null or (p_kind in ('event', 'journal') and e.kind = 'event') or (e.kind = 'note' and e.type = p_kind))
      and case when p_kind = 'journal' then e.importance = 0 else e.importance >= coalesce(p_min_importance, 1) end
      and (p_lane is null or e.lane = p_lane)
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
