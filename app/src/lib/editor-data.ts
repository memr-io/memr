// The editors' DOM-free half: choices, the link picker's ranking, checks before saving, and what changed.
// Shared by the event and entry editors here and by the new app.
import type { EntityDetail, EntitySummary, EventDetail, EventInput, FieldSuggestion } from "./api.js";

export const IMPORTANCE: [number, string][] = [
  [10, "10 · defines a life"], [9, "9 · life chapter"], [8, "8 · major milestone"], [7, "7 · milestone"],
  [6, "6 · notable"], [5, "5 · notable"], [4, "4 · detail"], [3, "3 · detail"], [2, "2 · trivia"], [1, "1 · trivia"],
  [0, "0 · journal entry"],
];
export const KINDS: [string, string][] = [["place", "Place"], ["person", "Person"], ["org", "Org"]];
export const CONFIDENCE: [string, string][] = [["confirmed", "Confirmed"], ["inferred", "Inferred"], ["unknown", "Unknown"]];
// Entries are only readable inside their namespace: "family" is shared with its members, nothing is public.
export const VISIBILITY: [string, string][] = [["private", "Private"], ["family", "Family"]];
export const DATE = /^\d{4}(-\d{2}(-\d{2})?)?$/;
export const SUBKIND_HINT: Record<string, string> = {
  place: "e.g. city, neighborhood, venue",
  person: "e.g. family, friend, bandmate",
  org: "e.g. job, school, band",
};

/** A link in the editor; a new entry (no id yet) may carry an entry action to carry out once it is added. */
export interface DraftLink { entity_id: string | null; role: string; name: string; act?: { action: string; value: string } }
export interface SpanRow { start: string; end: string }
/** One line in the link picker: one of the person's entries, something the deployment offers to add, or a new entry. */
export type Suggestion = { ent: EntitySummary } | { offer: FieldSuggestion } | { create: string };

/** How well a name matches what was typed: exact, prefix, word prefix, substring, letters in order; -1 for none. */
export function matchScore(name: string, q: string): number {
  const n = name.toLowerCase();
  if (n === q) return 0;
  if (n.startsWith(q)) return 1;
  if (n.split(/[\s,.\-/()]+/).some((w) => w.startsWith(q))) return 2;
  if (n.includes(q)) return 3;
  let i = 0;
  for (const c of n) if (c === q[i] && ++i === q.length) return 4;
  return -1;
}

/** Up to eight matches not already linked, best first, then "Create new" with what was typed. */
export function suggest(all: EntitySummary[], typed: string, links: DraftLink[]): Suggestion[] {
  const q = typed.trim().toLowerCase();
  if (!q) return [];
  const picked = new Set(links.filter((l) => l.entity_id).map((l) => `${l.role}:${l.entity_id}`));
  const hits = all.map((ent) => ({ ent, s: matchScore(ent.name, q) })).filter((h) => h.s >= 0 && !picked.has(`${h.ent.kind}:${h.ent.id}`))
    .sort((a, b) => a.s - b.s || a.ent.name.localeCompare(b.ent.name)).slice(0, 8);
  return [...hits.map((h): Suggestion => ({ ent: h.ent })), { create: typed.trim() }];
}

/** The to-do picker ("Waiting on"): up to `limit` of `all` whose name matches what was typed, best first, leaving out
 * the ones already chosen and `self`. Nothing until something is typed. */
export function pickTodos<T extends { id: string; name: string }>(all: T[], typed: string, chosen: string[], self: string, limit = 8): T[] {
  const q = typed.trim().toLowerCase();
  if (!q) return [];
  const skip = new Set([...chosen, self]);
  return all.map((o) => ({ o, s: matchScore(o.name, q) })).filter((h) => h.s >= 0 && !skip.has(h.o.id))
    .sort((a, b) => a.s - b.s || a.o.name.localeCompare(b.o.name)).slice(0, limit).map((h) => h.o);
}

/** The link picker's lines with what the deployment suggests for a new `kind` added (`got`), after the person's own
 * matches and before "Create new": a suggestion that is one of their entries (by id, or a `kind` entry of the same
 * name) links that entry and is left out when it is already listed or linked; the rest offer to add a new entry. */
export function withOffers(shown: Suggestion[], got: FieldSuggestion[], all: EntitySummary[], links: DraftLink[], kind: string): Suggestion[] {
  const listed = new Set(shown.flatMap((x) => ("ent" in x ? [x.ent.id] : [])));
  for (const l of links) if (l.entity_id) listed.add(l.entity_id);
  const named = new Set(links.filter((l) => !l.entity_id && l.role === kind).map((l) => l.name.toLowerCase()));
  const extra: Suggestion[] = [];
  const offers: Suggestion[] = [];
  for (const s of got) {
    const ent = s.entry ? all.find((x) => x.id === s.entry) ?? { id: s.entry, kind, name: s.label, subkind: null, sensitive: false }
      : all.find((x) => x.kind === kind && x.name.toLowerCase() === s.label.toLowerCase());
    if (ent) {
      if (!listed.has(ent.id)) { listed.add(ent.id); extra.push({ ent }); }
    } else if (!named.has(s.label.toLowerCase())) {
      named.add(s.label.toLowerCase());
      offers.push({ offer: s });
    }
  }
  const create = shown.filter((x) => "create" in x);
  return [...shown.filter((x) => !("create" in x)), ...extra, ...offers, ...create];
}

/** The link for a picked offer: a new `kind` entry named as offered, with the action to carry out once it is added. */
export const offerLink = (s: FieldSuggestion, kind: string): DraftLink =>
  ({ entity_id: null, role: kind, name: s.label, ...(s.act ? { act: { action: s.act, value: s.value } } : {}) });

/** The Add button: an exact name match links to it (the chosen kind breaks ties); otherwise a new one. */
export function linkFor(all: EntitySummary[], name: string, kind: string): DraftLink {
  const exact = all.filter((x) => x.name.toLowerCase() === name.toLowerCase());
  const same = exact.filter((x) => x.kind === kind);
  const hit = same.length === 1 ? same[0] : exact.length === 1 ? exact[0] : null;
  return hit ? { entity_id: hit.id, role: hit.kind, name: hit.name } : { entity_id: null, role: kind, name };
}

export const hasLink = (links: DraftLink[], l: DraftLink) =>
  links.some((x) => x.role === l.role && (l.entity_id ? x.entity_id === l.entity_id : !x.entity_id && x.name.toLowerCase() === l.name.toLowerCase()));

/** The spans an event starts the editor with: its pieces, or its one start and end. */
export const spanRowsOf = (e: Partial<EventDetail>): SpanRow[] => e.spans?.length
  ? e.spans.map((s) => ({ start: s.start, end: s.end ?? "" }))
  : [{ start: e.start ?? "", end: e.end ?? "" }];

export interface EventFields {
  title: string; lane: string; importance: number; summary: string; detail: string;
  confidence: string; visibility: string; sensitive: boolean; private?: boolean; source: string;
}

/** The event to save, from the form's fields and spans ("still going" belongs to the last span). */
export function eventDraft(f: EventFields, spans: SpanRow[], ongoing: boolean, had: EventDetail | null) {
  const rows = spans.map((r) => ({ start: r.start.trim(), end: r.end.trim() }));
  if (ongoing) rows[rows.length - 1].end = "";
  const first = rows[0], last = rows[rows.length - 1];
  return {
    rows,
    draft: {
      title: f.title.trim(),
      lane: f.lane,
      importance: f.importance,
      start: first.start || null,
      end: ongoing ? null : last.end || null,
      ongoing,
      // Two or more spans: the pieces (start and end above are their outer edges). One: back to a plain start and end.
      ...(rows.length > 1 || had?.spans ? { spans: rows.length > 1 ? rows.map((r) => ({ start: r.start, end: r.end || null })) : null } : {}),
      summary: f.summary.trim(),
      detail: f.detail.replace(/\s+$/, ""),
      confidence: f.confidence,
      visibility: f.visibility,
      sensitive: f.sensitive,
      ...(f.private !== undefined ? { private: f.private } : {}),
      source: f.source.trim(),
    },
  };
}
export type EventDraft = ReturnType<typeof eventDraft>["draft"];

/** What is wrong with an event before it is sent: a title, dates in the right form, spans that join up. */
export function eventProblems(draft: EventDraft, rows: SpanRow[], ongoing: boolean): string[] {
  const out: string[] = [];
  if (!draft.title) out.push("A title is needed.");
  for (const k of ["start", "end"] as const) {
    if (draft[k] && !DATE.test(draft[k]!)) out.push(`${k === "start" ? "Start" : "End"} should be YYYY, YYYY-MM or YYYY-MM-DD.`);
  }
  if (draft.end && !draft.start) out.push("An end date needs a start date (a year is enough).");
  if (rows.length > 1) {
    rows.forEach((r, i) => {
      if (!r.start) out.push(`Span ${i + 1} needs a start date.`);
      else if (!DATE.test(r.start)) out.push(`Span ${i + 1}: start should be YYYY, YYYY-MM or YYYY-MM-DD.`);
      if (r.end && !DATE.test(r.end)) out.push(`Span ${i + 1}: end should be YYYY, YYYY-MM or YYYY-MM-DD.`);
      if (!r.end && !(ongoing && i === rows.length - 1)) out.push(`Span ${i + 1} needs an end date (only the last can be still going).`);
    });
  }
  return out;
}

const spanKey = (s: { start: string; end: string | null }[] | null | undefined) => (s ?? []).map((x) => `${x.start}~${x.end ?? ""}`).join("|");

/** Only the fields that changed, so an edit doesn't touch the rest. */
export function eventChanges(before: EventDetail, after: Record<string, unknown>): Partial<EventInput> {
  const linkKey = (ls: { entity_id: string; role: string }[]) => ls.map((l) => `${l.role}:${l.entity_id}`).sort().join("|");
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(after)) {
    const was = (before as unknown as Record<string, unknown>)[k];
    if (k === "spans") {
      if (spanKey(v as never) !== spanKey(before.spans)) out.spans = v;
    } else if ((k === "start" || k === "end" || k === "ongoing") && (after.spans || before.spans)) {
      // With two or more spans the dates travel in the list. Going back to one, they are sent whole.
      if (!after.spans) out[k] = v;
    } else if (k === "links") {
      if (linkKey(v as never) !== linkKey(before.links)) out.links = v;
    } else if (k === "source") {
      if (v && v !== before.source) out.source = v;
    } else if ((was ?? "") !== (v ?? "") && !(was === null && v === "")) {
      out[k] = v;
    }
  }
  return out as Partial<EventInput>;
}

/** Only the entry fields that changed (meta, blockers and project compared as wholes). */
export function entityChanges(en: EntityDetail, draft: Record<string, unknown>): Record<string, unknown> {
  const was = en as unknown as Record<string, unknown>;
  return Object.fromEntries(Object.entries(draft).filter(([k, v]) =>
    k === "source" ? Boolean(v) && v !== en.source
      : k === "meta" ? JSON.stringify(was.meta ?? {}) !== JSON.stringify(v)
      : k === "blocked_by" ? JSON.stringify([...((was.blocked_by as string[]) ?? [])].sort()) !== JSON.stringify(v)
      : k === "project" ? ((was.project as { id: string } | null | undefined)?.id ?? null) !== v
      : (was[k] ?? "") !== (v ?? "")));
}

export const isLifeEntity = (kind: string) => ["person", "place", "org"].includes(kind);
