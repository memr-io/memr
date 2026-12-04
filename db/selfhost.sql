-- Self-hosted configuration, applied AFTER the hosted migrations: settings, schedules, and guards that only ever refuse.
-- (Anything that changes behavior belongs in a hosted migration or a documented decision, never here.)

-- 1. No hosted business schedules. In particular `memr-lifecycle` and `memr-purge` wind down and eventually DELETE
--    the data of lapsed plans; self-hosted promises that a lapsed license goes read-only and nothing is ever hidden or
--    deleted. The others (email, embed, pictures, rate pruning) talk to hosted Edge Functions through pg_net and vault
--    secrets that do not exist here; the Rust service does that work itself.
select cron.unschedule(jobid) from cron.job where jobname like 'memr-%';

-- 2. The license terms are the hosted `personal` plan: 1 seat, 1 namespace (already so in the hosted settings).
--    Hosted caps writes a month as a pricing placeholder; a person's own machine has no such cap.
update private.plan_settings set value = '100000000'::jsonb, description = 'Self-hosted: effectively unlimited'
 where plan = 'personal' and key in ('write_cap_month', 'rate_limit_per_minute');

-- 3. One user per install, enforced by the database and not only by the service: the license is "single user, single
--    namespace" (the second half is the plan's namespace_cap of 1, above). A second person can never be added.
create schema if not exists selfhost;
create or replace function selfhost.one_user() returns trigger language plpgsql as $$
begin
  if exists (select 1 from auth.users) then
    raise exception 'this install is licensed for one user';
  end if;
  return new;
end $$;
drop trigger if exists selfhost_one_user on auth.users;
create trigger selfhost_one_user before insert on auth.users for each row execute function selfhost.one_user();

-- 4. The service's own database role. It is NOT a superuser: it can only become `authenticated` per request (like PostgREST)
--    and ask who the owner is. Setup (migrations, the owner row, the plan) is done once, as the admin role, by `memrd init`.
--    The role itself is created by the image's first-run script (image/initdb/20-memr-app.sh) when MEMR_APP_PASSWORD is set.
create or replace function selfhost.owner() returns table (user_id uuid, namespace_id uuid)
  language sql stable security definer set search_path = '' as $$
  select u.id, n.id from auth.users u
    join public.namespaces n on n.billing_owner = u.id and n.kind = 'private'
   order by u.created_at limit 1
$$;
revoke all on function selfhost.owner() from public;
-- The owner's address, for whoami (the service role cannot read auth.users itself).
create or replace function selfhost.owner_email() returns text
  language sql stable security definer set search_path = '' as $$
  select u.email::text from auth.users u order by u.created_at limit 1
$$;
revoke all on function selfhost.owner_email() from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'memr_app') then
    grant usage on schema selfhost to memr_app;
    grant execute on function selfhost.owner() to memr_app;
    grant execute on function selfhost.owner_email() to memr_app;
  end if;
end $$;

-- 4b. Search by meaning. Hosted drains the embedding queue with an Edge Function that runs as `service_role`; here memrd does
--     it, and its login role is deliberately not service_role. These three functions are the only door: they hand out
--     queued text, store a vector, and queue entries that have none. Nothing else of service_role is lent to memr_app.
create or replace function selfhost.embedding_claim(p_limit int default null)
  returns table (msg_id bigint, namespace_id uuid, entry_id text, model text, text_hash text, content text)
  language sql security definer set search_path = '' as $$
  select c.msg_id, c.namespace_id, c.entry_id, c.model, c.text_hash, c.content from public.embedding_claim(p_limit) c
$$;
create or replace function selfhost.embedding_store(p_msg_id bigint, p_namespace uuid, p_entry text, p_model text, p_hash text, p_vec text)
  returns void language sql security definer set search_path = '' as $$
  select public.embedding_store(p_msg_id, p_namespace, p_entry, p_model, p_hash, p_vec)
$$;
create or replace function selfhost.embedding_enqueue_missing()
  returns int language sql security definer set search_path = '' as $$
  select private.embedding_enqueue_missing(null)
$$;
revoke all on function selfhost.embedding_claim(int), selfhost.embedding_store(bigint, uuid, text, text, text, text),
  selfhost.embedding_enqueue_missing() from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'memr_app') then
    grant execute on function selfhost.embedding_claim(int), selfhost.embedding_store(bigint, uuid, text, text, text, text),
      selfhost.embedding_enqueue_missing() to memr_app;
  end if;
end $$;

-- 5. Lanes: a person may delete any lane that has no events, built-in or not (decided 2026-12-01; hosted keeps "hide it
--    instead"). The hosted guard is copied with only the built-in refusal removed. A fresh install starts with four lanes
--    (life, career, relationship, travel): `memrd init` removes the other four built-ins from the new namespace, and only then,
--    so the seeding in the hosted migrations stays as it is and a lane someone deleted or re-added is never touched later.
create or replace function private.tg_lane_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if new.namespace_id <> old.namespace_id or new.key <> old.key or new.builtin <> old.builtin then
      raise exception 'a lane''s key cannot be changed: add a new lane and move the events';
    end if;
    return new;
  end if;
  if not exists (select 1 from public.namespaces where id = old.namespace_id) then return old; end if;
  if exists (select 1 from public.entry where namespace_id = old.namespace_id and kind = 'event' and lane = old.key and not deleted) then
    raise exception 'lane "%" still has events: move them to another lane first, or hide the lane', old.key;
  end if;
  return old;
end $$;
