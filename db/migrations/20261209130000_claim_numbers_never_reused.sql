-- claim_task numbers are never reused (found 2026-12-09). The lowest claude-N no live claim held was handed out, so a chat
-- that had finished its to-dos lost its number while it went on passing it back; the next new chat got the same number,
-- and either chat could then "renew" the other's to-do. Now each namespace keeps the highest number handed out (or passed
-- back), and a chat with no number gets the next one. The first time a namespace needs a number, the counter starts above
-- every claude-N its history and to-dos ever show, so chats numbered before this change keep theirs.

create table private.claim_numbers (
  namespace_id uuid primary key references public.namespaces (id) on delete cascade,
  last         integer not null check (last >= 0)
);
alter table private.claim_numbers enable row level security;
revoke all on private.claim_numbers from public, anon, authenticated;

-- The highest claude-N the namespace has ever used, seen in its to-dos and its history (a lock on the namespace is held).
create function private.claim_number_seed(g uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce(max(substr(b, 8)::int), 0) from (
    select lower(e.data ->> 'claimed_by') b from public.entry e where e.namespace_id = g
    union all
    select lower(h.after -> 'data' ->> 'claimed_by') from public.history h where h.namespace_id = g and h.tbl in ('entity', 'event')
    union all
    select lower(h.before -> 'data' ->> 'claimed_by') from public.history h where h.namespace_id = g and h.tbl in ('entity', 'event')
  ) s where b ~ '^claude-[0-9]{1,9}$'
$$;

-- Hand out the next number for namespace g. Only a member who can write there gets one.
create function private.next_claim_number(g uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if not private.can_write(g) then raise exception 'you cannot claim to-dos in this namespace'; end if;
  perform pg_advisory_xact_lock(hashtextextended('claim:' || g::text, 0));
  insert into private.claim_numbers (namespace_id, last) values (g, private.claim_number_seed(g) + 1)
  on conflict (namespace_id) do update set last = private.claim_numbers.last + 1
  returning last into n;
  return n;
end $$;

-- Record that number k is in use in namespace g, so it is never handed out to someone else.
create function private.note_claim_number(g uuid, k integer) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.can_write(g) then return; end if;
  if exists (select 1 from private.claim_numbers where namespace_id = g and last >= k) then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('claim:' || g::text, 0));
  insert into private.claim_numbers (namespace_id, last) values (g, greatest(k, private.claim_number_seed(g)))
  on conflict (namespace_id) do update set last = greatest(private.claim_numbers.last, k);
end $$;

revoke all on function private.claim_number_seed(uuid), private.next_claim_number(uuid),
                       private.note_claim_number(uuid, integer) from public, anon;
grant execute on function private.next_claim_number(uuid), private.note_claim_number(uuid, integer) to authenticated;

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
    v_by := 'claude-' || private.next_claim_number(p_namespace);
  elsif v_by ~ '^claude-[0-9]{1,9}$' then
    -- A number passed back (or picked by hand) is never handed out to another chat afterwards.
    perform private.note_claim_number(p_namespace, substr(v_by, 8)::int);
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
