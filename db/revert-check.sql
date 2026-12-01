-- Does hosted revert_change refuse to undo an older change after a newer one was reverted?
-- (The prototype had that bug. Scenario: add v1, update to v2, update to v3, revert v3's change, then revert v2's.)
\set ON_ERROR_STOP off
\set uid '00000000-0000-0000-0000-0000000000a1'
set role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'uid', 'role', 'authenticated')::text, false);
select id as ns from public.my_namespaces where kind = 'private' \gset
select (public.save_entry(:'ns'::uuid, '{"id":"note:plan","kind":"note","type":"note","title":"Plan","body":"v1","importance":6,"confidence":"confirmed","source":"from-assistant","sensitive":false,"date_status":"needs_date"}'::jsonb, '[]', '{}', null)) as c1 \gset
select (public.save_entry(:'ns'::uuid, '{"id":"note:plan","kind":"note","type":"note","title":"Plan","body":"v2","importance":6,"confidence":"confirmed","source":"from-assistant","sensitive":false,"date_status":"needs_date"}'::jsonb, '[]', '{}', null)) as c2 \gset
select (public.save_entry(:'ns'::uuid, '{"id":"note:plan","kind":"note","type":"note","title":"Plan","body":"v3","importance":6,"confidence":"confirmed","source":"from-assistant","sensitive":false,"date_status":"needs_date"}'::jsonb, '[]', '{}', null)) as c3 \gset
\echo changes :c1 :c2 :c3
\echo -- 1. revert the OLDER change (v2) while v3 stands: should be refused
select public.revert_change(:'ns'::uuid, :c2::bigint, false);
\echo -- 2. revert the newest (v3): should work
select public.revert_change(:'ns'::uuid, :c3::bigint, false);
select body from public.entry where id = 'note:plan' and namespace_id = :'ns'::uuid;
\echo -- 3. NOW revert v2 (its only later change, v3, was itself reverted): the prototype refused this
select public.revert_change(:'ns'::uuid, :c2::bigint, false);
select body from public.entry where id = 'note:plan' and namespace_id = :'ns'::uuid;
