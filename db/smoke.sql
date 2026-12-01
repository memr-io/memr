-- Does the hosted SQL work as the self-hosted data layer? Create the one user, give them a plan, then act as that
-- user (the way the Rust service will: set the JWT claims, then call the hosted functions unchanged).
\set ON_ERROR_STOP on
\set uid '00000000-0000-0000-0000-0000000000a1'

insert into auth.users (id, email) values (:'uid', 'owner@selfhost.test') on conflict do nothing;
select private.set_user_plan(:'uid'::uuid, 'personal');                   -- the install's license decides the plan (1 seat, 1 namespace)

set role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'uid', 'role', 'authenticated')::text, false);

select id as ns from public.my_namespaces where kind = 'private' \gset
\echo namespace :ns

-- A note and an event, exactly as the TypeScript tools build the rows (see supabase/functions/mcp/tools.ts).
select (public.save_entry(:'ns'::uuid,
  '{"id":"person:sam-lee","kind":"note","type":"person","title":"Sam Lee","body":"","data":{"tags":"wife, spouse"},"importance":6,"confidence":"confirmed","source":"from-assistant","sensitive":false,"date_status":"needs_date"}'::jsonb,
  '[]'::jsonb, '{}', 'smoke test')) as change_note \gset
select (public.save_entry(:'ns'::uuid,
  '{"id":"ev:2019-08-moved-to-denver","kind":"event","type":"home","lane":"home","title":"Moved to Denver","summary":"Moved to Denver","start_date":"2019-08","start_prec":"month","sort_start":"2019-08-01","sort_end":"2019-08-31","importance":5,"confidence":"confirmed","source":"from-kyle","date_status":"needs_date"}'::jsonb,
  '[]'::jsonb, '{}', null)) as change_event \gset
\echo changes :change_note :change_event

\echo -- search_entries (keyword)
select jsonb_pretty(to_jsonb(r)) from public.search_entries(array[:'ns'::uuid], 'denver', null, null, null, null, null, null, 5, null) r;
\echo -- search by a tag
select count(*) as hits_for_spouse from public.search_entries(array[:'ns'::uuid], 'spouse', null, null, null, null, null, null, 5, null);
\echo -- recent_changes
select * from public.recent_changes(array[:'ns'::uuid], 5, null, null);
\echo -- namespace_limits
select public.namespace_limits(:'ns'::uuid);
\echo -- revert the event
select public.revert_change(:'ns'::uuid, :change_event::bigint, false);
select count(*) as events_left from public.search_entries(array[:'ns'::uuid], 'denver', null, null, null, null, null, null, 5, null);
