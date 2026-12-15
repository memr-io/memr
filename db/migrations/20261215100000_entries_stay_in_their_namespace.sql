-- Entries are only readable inside their namespace.
--
--  * Visibility takes private or family ("shared" in the tools and the app). The schema also allowed 'public', but nothing
--    ever read it: no policy, function or screen gives a 'public' entry to anyone outside its namespace. It is refused
--    now, so nobody can set a value that looks like it publishes something. A row that already holds it keeps it (it
--    still means nothing) and can be edited as before; it just cannot be set again once changed.
--  * Links already stay inside one namespace (private.link_pair_ok), so nothing else is needed for them.

create or replace function private.tg_entry_visibility() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.visibility = 'public' and (tg_op = 'INSERT' or old.visibility is distinct from 'public') then
    raise exception 'an entry cannot be made public: entries are only readable inside their namespace (use private or shared)';
  end if;
  return new;
end $$;
revoke all on function private.tg_entry_visibility() from public;

drop trigger if exists entry_visibility on public.entry;
create trigger entry_visibility before insert or update of visibility on public.entry
  for each row execute function private.tg_entry_visibility();
