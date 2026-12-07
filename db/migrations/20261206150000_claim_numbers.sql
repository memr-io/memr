-- claim_task numbers: the id a claim is held under is claude-N. Called without a name (p_by null or empty), claim_todo hands
-- out the lowest free N in the namespace and says it in `by`; a chat that already has a number passes claude-N again to renew
-- or to take more to-dos under the same id. Names are still taken as given (the panel claims as "me").

create or replace function public.claim_todo(p_namespace uuid, p_id text, p_by text default null, p_reason text default null) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  r public.entry;
  v_by text := left(lower(btrim(coalesce(p_by, ''))), 60);   -- empty: the number is handed out below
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

  if v_by = '' then
    -- No name given: hand out the lowest claude-N no live claim in this namespace holds. The advisory lock makes two
    -- simultaneous claims take turns, so they never get the same number; a lapsed lease does not hold its number.
    perform pg_advisory_xact_lock(hashtextextended('claim:' || p_namespace::text, 0));
    select 'claude-' || k into v_by from generate_series(1, 10000) k
     where not exists (select 1 from public.entry e
                       where e.namespace_id = p_namespace and not e.deleted and e.data ->> 'status' = 'in_progress'
                         and lower(e.data ->> 'claimed_by') = 'claude-' || k
                         and coalesce(e.data ->> 'claimed_seen', e.data ->> 'claimed_at', '') >= private.claim_time(now() - private.claim_lease()))
     order by k limit 1;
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
