-- Row-level security asked private.can_read / private.can_write once per row. Each is a security-definer function that
-- looks up the caller's membership and the namespace's state, about a quarter of a millisecond a call, so reading
-- 2,000 to-dos spent over a second on the policy alone. The same question now runs once per query: the namespaces
-- the caller may read (or write) as an array, and each row checks its namespace against it. Who may see or change
-- what is unchanged: the arrays hold exactly the namespaces for which can_read / can_write is true.

create or replace function private.readable_namespaces() returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(m.namespace_id), '{}')
  from public.namespace_members m
  where m.user_id = auth.uid()
    and private.namespace_state(m.namespace_id) in ('active', 'read_only')
$$;

create or replace function private.writable_namespaces() returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(m.namespace_id), '{}')
  from public.namespace_members m
  where m.user_id = auth.uid()
    and m.role in ('owner', 'admin', 'member')
    and private.namespace_state(m.namespace_id) = 'active'
$$;

revoke all on function private.readable_namespaces() from public;
revoke all on function private.writable_namespaces() from public;
grant execute on function private.readable_namespaces() to authenticated;
grant execute on function private.writable_namespaces() to authenticated;

-- `(select ...)::uuid[]` makes the planner run the function once for the whole query (an init plan).
alter policy entry_select on public.entry
  using ((namespace_id = any ((select private.readable_namespaces())::uuid[]))
         and ((private_to is null) or (private_to = (select auth.uid()))));

alter policy entry_update on public.entry
  using ((namespace_id = any ((select private.writable_namespaces())::uuid[]))
         and ((private_to is null) or (private_to = (select auth.uid()))))
  with check ((namespace_id = any ((select private.writable_namespaces())::uuid[]))
         and ((private_to is null) or (private_to = (select auth.uid()))));

alter policy link_select on public.link
  using ((namespace_id = any ((select private.readable_namespaces())::uuid[]))
         and private.entry_visible(namespace_id, from_id) and private.entry_visible(to_namespace_id, to_id));

alter policy link_delete on public.link
  using ((namespace_id = any ((select private.writable_namespaces())::uuid[]))
         and private.entry_visible(namespace_id, from_id) and private.entry_visible(to_namespace_id, to_id));

alter policy history_select on public.history
  using ((namespace_id = any ((select private.readable_namespaces())::uuid[]))
         and ((private_to is null) or (private_to = (select auth.uid())))
         and ((tbl <> all (array['event', 'entity'])) or private.entry_visible(namespace_id, row_id))
         and ((tbl <> 'link') or (private.entry_visible(namespace_id, row_id)
              and private.entry_visible(namespace_id, coalesce(after ->> 'to_id', before ->> 'to_id')))));

alter policy lane_select on public.lane
  using (namespace_id = any ((select private.readable_namespaces())::uuid[]));

alter policy embedding_select on public.embedding
  using ((namespace_id = any ((select private.readable_namespaces())::uuid[]))
         and private.entry_visible(namespace_id, entry_id));
