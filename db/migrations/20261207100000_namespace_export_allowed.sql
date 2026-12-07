-- `export_entries`, `export_links` and `export_history` ask this first, but the baseline left it out, so all three failed
-- with "function does not exist". A member may export a namespace they can still see (including one that is export-only).
create or replace function public.namespace_export_allowed(p_namespace uuid) returns boolean
    language sql stable security definer
    set search_path to ''
    as $$ select private.can_see(p_namespace) $$;
revoke all on function public.namespace_export_allowed(uuid) from public;
grant execute on function public.namespace_export_allowed(uuid) to authenticated, service_role;
