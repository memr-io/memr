-- claim_task ids name the assistant's client (found 2026-12-16): every claim was claude-N, also from Cursor or any other
-- client. The server now passes the client's name and a dash (cursor-), and gets cursor-7: the number still comes from the
-- namespace's one counter, so a number is never shared whatever the name. No name at all gets agent-N. Ids already
-- handed out (claude-N) keep working, and every <name>-N counts when the counter is first seeded.

create or replace function private.claim_number_seed(g uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce(max(substring(b from '-([0-9]+)$')::int), 0) from (
    select lower(e.data ->> 'claimed_by') b from public.entry e where e.namespace_id = g
    union all
    select lower(h.after -> 'data' ->> 'claimed_by') from public.history h where h.namespace_id = g and h.tbl in ('entity', 'event')
    union all
    select lower(h.before -> 'data' ->> 'claimed_by') from public.history h where h.namespace_id = g and h.tbl in ('entity', 'event')
  ) s where b ~ '^[a-z]{1,16}-[0-9]{1,9}$'
$$;

create or replace function public.claim_todo(p_namespace uuid, p_id text, p_by text default null, p_reason text default null) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  r public.entry;
  v_by text := left(lower(btrim(coalesce(p_by, ''))), 60);   -- empty or "<client>-": the number is handed out below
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
    v_by := 'agent-' || private.next_claim_number(p_namespace);
  elsif v_by ~ '^[a-z]{1,16}-$' then
    -- the client's name and a dash (cursor-): the number is handed out
    v_by := v_by || private.next_claim_number(p_namespace);
  elsif v_by ~ '^[a-z]{1,16}-[0-9]{1,9}$' then
    -- A number passed back (or picked by hand) is never handed out to another chat afterwards.
    perform private.note_claim_number(p_namespace, substring(v_by from '-([0-9]+)$')::int);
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
