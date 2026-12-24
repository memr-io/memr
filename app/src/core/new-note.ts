// What the New note form asks for each type of note, and the entry it makes. Pure (no React), so it can be tested with plain node.
import { SUBKIND_HINT } from "../lib/editor-data.js";
import type { ProjectNode } from "../lib/projects.js";
import { today } from "./today";

/** What was typed and picked. It is kept while the type changes, so picking the wrong type first loses nothing. */
export interface NewNoteFields { name: string; subkind: string; tags: string; inside: string; detail: string; /** The day a journal entry is for; empty: today. */ day: string }
export const EMPTY_NOTE: NewNoteFields = { name: "", subkind: "", tags: "", inside: "", detail: "", day: "" };

export interface NoteForm {
  /** The type's name in the dropdown. */
  title: string;
  /** What its first field asks for, when that is not a name. */
  name?: { label: string; placeholder: string };
  /** Whether it is for a day. */
  day?: boolean;
  /** What kind of person, place or organization it is. */
  subkind?: { label: string; placeholder: string };
  /** Other words that should find it. */
  tags?: { label: string; placeholder: string };
  /** Whether it can sit inside another note. */
  inside: boolean;
  detail: { label: string; placeholder: string };
}

const FORMS: Record<string, NoteForm> = {
  project: { title: "Project", inside: true, detail: { label: "Detail", placeholder: "What it is for" } },
  note: { title: "Note", inside: true, detail: { label: "Detail", placeholder: "Write something" } },
  topic: { title: "Topic", inside: true, detail: { label: "Detail", placeholder: "What it covers" } },
  goal: { title: "Goal", inside: true, detail: { label: "Detail", placeholder: "What reaching it looks like" } },
  person: {
    title: "Person", inside: false, subkind: { label: "Relationship", placeholder: SUBKIND_HINT.person },
    tags: { label: "Tags", placeholder: "Comma separated, e.g. wife, spouse" }, detail: { label: "Notes", placeholder: "Who they are" },
  },
  place: { title: "Place", inside: false, subkind: { label: "Kind of place", placeholder: SUBKIND_HINT.place }, detail: { label: "Notes", placeholder: "What it is to you" } },
  org: { title: "Organization", inside: false, subkind: { label: "Kind of organization", placeholder: SUBKIND_HINT.org }, detail: { label: "Notes", placeholder: "What it is to you" } },
  // not a note but kept like one: an event at importance 0 (core/journal.ts), made by api.addJournal
  journal: { title: "Journal entry", name: { label: "What happened", placeholder: "Took the dog to the lake" }, day: true, inside: false, detail: { label: "Details", placeholder: "Anything more to remember" } },
};

export const noteForm = (kind: string): NoteForm => FORMS[kind] ?? { ...FORMS.note, title: kind.charAt(0).toUpperCase() + kind.slice(1) };

/** The entry to add: only what this type's form shows, and only what was filled in. */
export function newNote(kind: string, f: NewNoteFields) {
  const form = noteForm(kind);
  const subkind = form.subkind ? f.subkind.trim() : "";
  const tags = form.tags ? f.tags.split(",").map((x) => x.trim()).filter(Boolean) : [];
  const detail = f.detail.trimEnd();
  return {
    kind, name: f.name.trim(),
    ...(subkind ? { subkind } : {}),
    ...(tags.length ? { meta: { tags } } : {}),
    ...(form.inside && f.inside ? { parent_id: f.inside } : {}),
    ...(detail ? { detail } : {}),
  };
}

/** A journal entry from the same form: its line, its day (today when left empty) and its details. */
export const newJournal = (f: NewNoteFields): [text: string, day: string, detail?: string] => {
  const detail = f.detail.trimEnd();
  const text = f.name.trim(), day = f.day.trim() || today();
  return detail ? [text, day, detail] : [text, day];
};

/** The notes a new one can sit in, as the options of a dropdown: the outline in order, each level set in a little. */
export function insideOptions(nodes: ProjectNode[], depth = 0): [string, string][] {
  return nodes.flatMap((n): [string, string][] => [[n.id, "\u2003".repeat(depth) + n.name], ...insideOptions(n.children, depth + 1)]);
}
