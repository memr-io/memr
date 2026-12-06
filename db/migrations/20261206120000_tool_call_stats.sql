-- Retrieval telemetry (Kyle, 2026-12-05): one row per MCP tool call, so notes can be restructured to be found faster
-- (reads per note, empty searches, calls per session; the usage report builds on this table).
--
--  * What a row holds: when, the namespace the call acted in, the tool, an optional session id (the client's own, if it sends one),
--    the size of the answer in bytes, how many entries it returned, whether a search came back empty, whether the call
--    failed, and the ids of the entries returned. Never note text: no names, no details, no query text.
--  * Written only through record_tool_call (a member of the namespace, for that namespace); there is no insert, update or
--    delete policy. Members can read their namespace's rows (the report). Rows go with the namespace.
--  * Writing a row is not a write for the monthly count (it is bookkeeping, not content).
--  * The service turns recording off with MEMR_TOOL_STATS=off (nothing is sent to the database then).

create table public.tool_calls (
  id            bigint generated always as identity primary key,
  at            timestamptz not null default now(),
  namespace_id  uuid not null references public.namespaces (id) on delete cascade,
  tool          text not null check (length(tool) between 1 and 64),
  session_id    text check (length(session_id) <= 128),
  result_bytes  integer not null check (result_bytes >= 0),
  result_count  integer not null check (result_count >= 0),
  empty_search  boolean not null default false,
  is_error      boolean not null default false,
  entry_ids     text[] not null default '{}' check (cardinality(entry_ids) <= 200)
);

create index tool_calls_namespace_at on public.tool_calls (namespace_id, at desc);
create index tool_calls_session on public.tool_calls (namespace_id, session_id) where session_id is not null;

alter table public.tool_calls enable row level security;

create policy tool_calls_select on public.tool_calls for select to authenticated
  using (private.can_read(namespace_id));

revoke all on public.tool_calls from public, anon, authenticated;
grant select on public.tool_calls to authenticated;

create function public.record_tool_call(p_namespace uuid, p_tool text, p_session text, p_bytes integer, p_count integer,
                                        p_empty boolean, p_error boolean, p_ids text[])
returns void language plpgsql security definer set search_path = '' as $$
begin
  -- not a member (or not signed in): nothing is recorded, and nothing is said about the namespace
  if not private.can_read(p_namespace) then return; end if;
  insert into public.tool_calls (namespace_id, tool, session_id, result_bytes, result_count, empty_search, is_error, entry_ids)
  values (p_namespace, left(p_tool, 64), nullif(left(p_session, 128), ''), greatest(p_bytes, 0), greatest(p_count, 0),
          coalesce(p_empty, false), coalesce(p_error, false), coalesce(p_ids[1:200], '{}'));
end $$;

revoke execute on function public.record_tool_call(uuid, text, text, integer, integer, boolean, boolean, text[]) from public, anon;
grant execute on function public.record_tool_call(uuid, text, text, integer, integer, boolean, boolean, text[]) to authenticated;
