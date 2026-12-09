-- Renaming a note keeps [[Title]] links to it working (found 2026-12-08). A link names its target by title, so a rename
-- left every note that linked by the old title pointing at nothing: the link stopped resolving, the backlink vanished, and
-- nothing said so. Now, when an entry's title changes, the notes whose [[Old title]] links resolved to it are rewritten to
-- [[New title]] (keeping any #section and |label), one history row each with its own reason, so the change can be undone.
-- When the new title is shared with another entry, a link by title would be ambiguous, so the link names the id instead.

-- Rewrite [[old ...]] to [[new ...]] in text, case-insensitively, keeping what follows the target (#section, |label).
create function private.rename_wikilinks(p_text text, p_old text, p_new text) returns text
language sql immutable set search_path = '' as $$
  select regexp_replace(coalesce(p_text, ''),
    '\[\[\s*' || regexp_replace(btrim(p_old), '([.\\^$|?*+()\[\]{}])', '\\\1', 'g') || '\s*(?=[]|#])',
    '[[' || replace(p_new, '\', '\\'), 'gi')
$$;

create or replace function private.tg_entry_mentions() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  ids text[] := array[new.id];
  v_target text;
  v_reason text;
begin
  if coalesce(current_setting('memr.purging', true), '') = 'on' then return new; end if;
  if tg_op = 'UPDATE' and new.summary = old.summary and new.body = old.body and new.title = old.title
     and new.deleted = old.deleted and new.type = old.type then
    return new;
  end if;
  -- A rename: links that reached this entry by its old title follow it to the new one.
  if tg_op = 'UPDATE' and not new.deleted and not old.deleted
     and lower(btrim(new.title)) <> lower(btrim(old.title)) and btrim(old.title) <> '' and btrim(new.title) <> ''
     and new.title !~ '[]|#[\n]' then
    v_target := case when private.resolve_wikilink(new.namespace_id, new.title) = new.id then btrim(new.title) else new.id end;
    v_reason := current_setting('memr.reason', true);
    perform set_config('memr.reason', left(format('links follow the rename of "%s" to "%s"', old.title, new.title), 300), true);
    update public.entry e
       set summary = private.rename_wikilinks(e.summary, old.title, v_target),
           body = private.rename_wikilinks(e.body, old.title, v_target)
     where e.namespace_id = new.namespace_id and e.id <> new.id and not e.deleted
       and exists (select 1 from public.link l where l.namespace_id = e.namespace_id and l.from_id = e.id and l.role = 'mention'
                     and l.to_namespace_id = new.namespace_id and l.to_id = new.id)
       and position(lower('[[') in lower(e.summary || e.body)) > 0
       and (private.rename_wikilinks(e.summary, old.title, v_target) is distinct from coalesce(e.summary, '')
            or private.rename_wikilinks(e.body, old.title, v_target) is distinct from coalesce(e.body, ''));
    perform set_config('memr.reason', coalesce(v_reason, ''), true);
  end if;
  -- Entries whose text names this one (by its title, its old title or its id) may now resolve or stop resolving.
  ids := ids || coalesce(array(
    select e.id from public.entry e
    where e.namespace_id = new.namespace_id and e.id <> new.id and not e.deleted
      and (position(lower('[[' || new.title) in lower(e.summary || e.body)) > 0
        or position(lower('[[' || new.id) in lower(e.summary || e.body)) > 0
        or (tg_op = 'UPDATE' and position(lower('[[' || old.title) in lower(e.summary || e.body)) > 0))), '{}');
  perform private.sync_mentions(new.namespace_id, ids);
  return new;
end $$;
