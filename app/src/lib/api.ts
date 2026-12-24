// The data the app reads and writes, and the client for memrd's JSON API (same origin, `/api`).
// `Api` is everything the app asks of a data source; a host that is not memrd supplies its own (see host.ts).
import type { EventInput, EventRecord, EntityRecord, Link } from "./types.js";
import type { LiveState } from "./host.js";
import type { UsageReport } from "./usage.js";

export type { EventInput, EventRecord, EntityRecord, Link, LiveState };
export type { UsageReport, UsageNote, UsageVisit, UsageSuggestion } from "./usage.js";
export { api } from "./host.js";

export interface EntitySummary { id: string; kind: string; name: string; subkind: string | null; sensitive: boolean }

export interface EventSummary {
  id: string;
  parent_id: string | null;
  lane: string;
  level: 1 | 2 | 3;
  importance: number;
  title: string;
  summary: string;
  /** Journal entries only, from `range`: their whole text (a long one's title is its beginning) or their details. */
  detail?: string;
  start: string | null;
  start_precision: "year" | "month" | "day" | null;
  end: string | null;
  end_precision: "year" | "month" | "day" | null;
  ongoing: boolean;
  /** An event that happens in pieces: every piece, in order (start and end above are its outer edges). Two or more, else absent. */
  spans?: { start: string; end: string | null }[];
  date_status: "exact" | "needs_date" | "good_enough";
  status: string;
  confidence: string;
  visibility: string;
  sensitive: boolean;
  /** Hosted, in a shared namespace: only its author can see it. */
  private?: boolean;
  /** The path of its picture, if it has one (see `pictureUrl`). */
  picture?: string;
  /** The org the event is linked to (role "org"), if any; the first one when there are several. Set by `range`. */
  org?: { id: string; name: string } | null;
  /** A to-do with a lane, on the timeline as a work ticket (`range` lists them with the events): from its first day of
   * activity until done, or still going on while open. */
  kind?: "todo";
  /** A ticket's status: open, in_progress, done. */
  todo_status?: string;
  /** A ticket's days of activity (YYYY-MM-DD, UTC): an edit, a status change or a log line. */
  activity?: string[];
  /** A ticket's own log note, if it has one. */
  log_id?: string;
}

import type { LaneDef } from "./lanes.js";

export interface Manifest {
  lanes: { lane: string; count: number }[];
  span: { from: string | null; to: string | null };
  chapters: EventSummary[];
  counts: { events: number; needs_date: number; needs_detail: number; undated: number; entities: number };
}

/** An entry that has a [[link]] to this one. */
export interface Backlink { id: string; kind: string; title: string }
/** A to-do's blockers and what it blocks, with their status. */
export interface TodoRef { id: string; name: string; status: string }
type Wiki = { mentions: Record<string, { id: string; kind: string; title: string } | null>; backlinks: Backlink[] };
/** A task inside an event: due with the event; "expired" once the event has passed and it is still open (hosted only). */
export interface TaskRow { id: string; name: string; status: string; due: string | null; assignee?: string | null; claimed?: Claim | null }
/** Extra lines a deployment may add to an event's card, and the credit they need (both empty when there are none). */
export type EventExtra = { lines: string[]; credit: { text: string; url?: string }[] };
/** An action a deployment offers on an entry's page: a button that sends `id` back, with the text typed in a field when
 * it has `input` (the field's placeholder), else its fixed `value`. `suggest` names the field the deployment offers
 * suggestions for as the person types (see `Api.suggest`); picking one sends this action with the suggestion's value. */
export type ExtraAction = { id: string; label: string; input?: string; value?: string; suggest?: string };
/** Something a field could mean, offered by the deployment as the person types: `label` shows, `value` is sent. In a field
 * that links an entry, it may be one of the person's own entries (`entry`, its id), or something to add (`act`: an entry
 * action carried out with `value` on the entry added from it, named `label`). */
export type FieldSuggestion = { label: string; value: string; entry?: string; act?: string };
/** The suggestions for what is typed in a field, and the credit they need (shown under them). */
export type FieldSuggestions = { suggestions: FieldSuggestion[]; credit?: EventExtra["credit"] };
/** Extra lines a deployment may add to an entry's page, the actions it offers there, and a note on the last action. */
export type EntryExtra = EventExtra & { actions?: ExtraAction[]; note?: string };
export type EventDetail = Omit<EventRecord, "links"> & { links: (Link & { name: string })[]; children: EventSummary[]; tasks?: TaskRow[]; effective?: { start: string | null; end: string | null; ongoing: boolean } } & Wiki;
export type EntityDetail = EntityRecord & {
  events: EventSummary[]; blockers?: TodoRef[]; blocks?: TodoRef[];
  /** A to-do's project, or the event it is a task of (kind "event"), if it has one. */
  project?: { id: string; name: string; kind?: string } | null;
  /** A task of an event: whether it has expired, and its due date (the event's unless it has its own). */
  expired?: boolean; due_effective?: string | null;
  /** A project's to-dos. */
  todos?: TodoRef[];
} & Wiki;

/** The plan and what is left of it this month (namespace_limits). A self-hosted install has no plan to show. */
export interface Limits {
  plan: string;
  state: string;
  write_cap_month: number | null;
  writes_this_month: number;
  writes_left: number | null;
  writes_reset: string;
  allowed_kinds: string[];
  kind_caps: Record<string, number>;
  kind_counts: Record<string, number>;
  embeddings: boolean;
}
export type Gap = EventSummary & { search_window: string };
export type DetailGap = EventSummary & { question: string };

/** One change: everything a single edit or agent call wrote, and whether it was undone. */
export interface Change {
  change: number;
  at: string;
  actor: string;
  reason: string | null;
  reverted: boolean;
  /** `journal`: it is a journal entry (an event at importance 0). */
  entries: { id: string; action: string; title?: string; journal?: boolean }[];
}

/** One row of the notes list (to-dos, memories, projects and so on). */
/** Every open or done to-do and who waits on whom: an edge `from` waits on `to`. */
export interface TodoGraph {
  nodes: { id: string; name: string; status: string; assignee: string | null; due: string | null }[];
  edges: { from: string; to: string }[];
}

/** One page or to-do in a page's tree: everything nested under it, any depth. */
export interface TreeNode {
  id: string;
  kind: string;
  name: string;
  status: string | null;
  due: string | null;
  assignee: string | null;
  /** A note's role inside its project (rules, decisions, log, scratch), if it has one. */
  subkind?: string | null;
  children: TreeNode[];
}
/** A page's place in the hierarchy: the pages above it (outermost first) and everything below it. */
export interface PageTree { ancestors: { id: string; kind: string; name: string }[]; children: TreeNode[] }

export interface Claim { by: string; at: string; seen?: string; stale?: boolean }

/** A to-do's meta with a new status. Only an in-progress to-do carries a claim, so any other status drops it. */
export function withStatus(meta: Record<string, unknown>, status: string): Record<string, unknown> {
  const { claimed_by: _by, claimed_at: _at, claimed_seen: _seen, ...rest } = meta;
  return status === "in_progress" ? { ...meta, status } : { ...rest, status };
}

export interface NoteRow {
  id: string;
  kind: string;
  name: string;
  snippet: string;
  status: string | null;
  due: string | null;
  /** To-dos: who does it (a name or an assistant), if anyone. */
  assignee?: string | null;
  tags: string[] | null;
  meta: Record<string, unknown>;
  /** A page's role inside its parent (rules, log, decisions, scratch), if it has one. Older servers leave it out. */
  subkind?: string | null;
  /** To-dos: the unfinished to-dos in the way (empty or missing when it can be started). */
  blocked_by?: { id: string; name: string }[];
  /** An in-progress to-do: which assistant holds it, since when, and whether the claim lapsed (6 hours without a renewal). */
  claimed?: Claim | null;
  /** To-dos: the project it belongs to, or the event it is a task of (kind "event"), if any. */
  project?: { id: string; name: string; kind?: string; start?: string | null; end?: string | null } | null;
  updated: string;
}

export const NOTE_KINDS: [string, string][] = [
  ["todo", "To-dos"], ["memory", "Memory"], ["project", "Projects"], ["topic", "Topics"], ["goal", "Goals"], ["note", "Notes"], ["scratch", "Scratch"],
];

/** A search hit: an event or a note, ranked by meaning and keywords together. */
export interface FindHit {
  id: string;
  /** "event", or the kind of note (person, place, org, memory, todo...) */
  kind: string;
  title: string;
  summary: string;
  lane: string | null;
  importance: number;
  start: string | null;
  end: string | null;
  ongoing: boolean;
  sensitive: boolean;
  score: number;
  match: "keyword" | "meaning" | "both";
  /** A few words of the entry's text around the first word of the query in it, on one line ("" when its text has none of
   *  them: a match by meaning, or in the title or summary). Older servers leave it out. */
  snippet?: string;
}

export class ApiError extends Error {
  status: number;
  problems: string[];
  constructor(status: number, problems: string[]) {
    super(problems.join("; ") || `request failed (${status})`);
    this.name = "ApiError";
    this.status = status;
    this.problems = problems;
  }
  /** An ApiError from another copy of this module (a host page's own data client is bundled apart from the app) counts too. */
  static [Symbol.hasInstance](e: unknown): boolean {
    return e instanceof Error && e.name === "ApiError" && typeof (e as ApiError).status === "number" && Array.isArray((e as ApiError).problems);
  }
}

export async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/${path}`, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.problems ?? [body.error ?? res.statusText]);
  return body as T;
}

export const id = (s: string) => encodeURIComponent(s);
export const post = <T>(path: string, body: unknown = {}) => call<T>(path, { method: "POST", body: JSON.stringify(body) });

export const send = <T>(method: string, path: string, body: unknown) => call<T>(path, { method, body: JSON.stringify(body) });

/** Everything the app asks of its data source. memrd's `/api` implements it (`createApi`); a hosted deployment brings its own. */
export interface Api {
  // pictures (offered when `caps.pictures`)
  /** `small`: a small one, for a card. */
  pictureUrl(path: string, small?: boolean): Promise<string | null>;
  setPicture(entryId: string, file: Blob): Promise<void>;
  removePicture(entryId: string): Promise<void>;
  // lanes: each namespace has its own
  lanes(): Promise<LaneDef[]>;
  addLane(label: string, color?: string | null): Promise<void>;
  updateLane(key: string, changes: { label?: string; color?: string | null; hidden?: boolean }): Promise<void>;
  reorderLanes(keys: string[]): Promise<void>;
  deleteLane(key: string): Promise<void>;
  // reading
  manifest(): Promise<Manifest>;
  range(q: { from: string; to: string; min_importance: number; lanes: string[] }): Promise<EventSummary[]>;
  event(eventId: string): Promise<EventDetail>;
  /** The extra lines for an event's card, for a reader in `locale` (a BCP 47 tag such as `en-US`). */
  eventExtra(eventId: string, locale?: string): Promise<EventExtra>;
  /** The extra lines and actions for an entry's page (a person, place, org or note). */
  entryExtra(entryId: string, locale?: string): Promise<EntryExtra>;
  /** Carry out one of those actions; answers what the page shows after it. */
  entryExtraAct(entryId: string, action: string, value: string | undefined, locale?: string): Promise<EntryExtra>;
  /** Suggestions the deployment offers for what is typed so far in `field` (none from an install that adds none). */
  suggest(field: string, value: string, locale?: string, signal?: AbortSignal): Promise<FieldSuggestions>;
  entity(entityId: string): Promise<EntityDetail>;
  find(q: string, limit?: number, signal?: AbortSignal): Promise<FindHit[]>;
  gaps(): Promise<Gap[]>;
  detailGaps(): Promise<DetailGap[]>;
  entities(): Promise<EntitySummary[]>;
  changes(limit?: number): Promise<Change[]>;
  notes(kind: string, status?: string, ready?: boolean): Promise<NoteRow[]>;
  todoGraph(): Promise<TodoGraph>;
  /** Open task count per event. */
  taskCounts(eventIds: string[]): Promise<Record<string, number>>;
  /** The plan and what is left of it, or null when there is none to show. */
  limits(): Promise<Limits | null>;
  /** How the notes are being found (Settings > Usage); a client without one leaves the tab out. */
  usageReport?(days?: number): Promise<UsageReport>;
  /** A page's place in the hierarchy. */
  tree(entityId: string): Promise<PageTree>;
  // writing: each is one change that can be undone
  flagDetail(eventId: string, question: string | null): Promise<{ needs_detail: string | null }>;
  markDate(eventId: string, date_status: "good_enough" | "needs_date"): Promise<{ date_status: string }>;
  revert(change: number): Promise<{ change: number }>;
  removeEvent(eventId: string): Promise<{ id: string }>;
  addEvent(e: Partial<EventInput>): Promise<{ id: string }>;
  /** A line for the journal, on `day`: an event at importance 0, private to its author in a shared namespace. */
  addJournal(text: string, day: string, detail?: string): Promise<{ id: string }>;
  editEvent(eventId: string, changes: Partial<EventInput>): Promise<EventDetail>;
  addEntity(e: { kind: string; name: string; detail?: string; meta?: Record<string, unknown>; subkind?: string; parent_id?: string }): Promise<{ id: string }>;
  removeEntity(entityId: string): Promise<{ id: string }>;
  editEntity(entityId: string, changes: Partial<EntityRecord>): Promise<EntityDetail>;
  /** Take a to-do for yourself. Atomic, like an assistant's claim_task: `claimed: false` says who holds it or why not. */
  claimTodo(entityId: string, by: string): Promise<{ claimed: boolean; reason?: string; held_by?: string; blocked_by?: unknown }>;
}

/** The client for memrd's `/api` (same origin, signed in by the session cookie). */
export function createApi(): Api {
  return {
    pictureUrl: async (path, small) => (await call<{ url: string | null }>(`picture-url?${new URLSearchParams({ path, ...(small ? { size: "small" } : {}) })}`)).url,
    setPicture: async (entryId, file) => {
      const res = await fetch(`/api/entries/${id(entryId)}/picture`, { method: "PUT", headers: { "content-type": file.type || "application/octet-stream" }, body: file });
      if (!res.ok) { const b = await res.json().catch(() => ({})); throw new ApiError(res.status, b.problems ?? [res.statusText]); }
    },
    removePicture: async (entryId) => { await send("DELETE", `entries/${id(entryId)}/picture`, {}); },
    lanes: () => call<LaneDef[]>("lanes"),
    addLane: async (label, color) => { await post("lanes", { label, color: color || null }); },
    updateLane: async (key, changes) => { await send("PATCH", `lanes/${id(key)}`, changes); },
    reorderLanes: async (keys) => { await send("PUT", "lanes-order", { keys }); },
    deleteLane: async (key) => { await send("DELETE", `lanes/${id(key)}`, {}); },
    manifest: () => call<Manifest>("manifest"),
    range: (q) => call<EventSummary[]>(`range?${new URLSearchParams({ from: q.from, to: q.to, min_importance: String(q.min_importance), lanes: q.lanes.join(",") })}`),
    event: (eventId) => call<EventDetail>(`events/${id(eventId)}`),
    eventExtra: (eventId, locale) => call<EventExtra>(`events/${id(eventId)}/extra${locale ? `?${new URLSearchParams({ locale })}` : ""}`),
    entryExtra: (entryId, locale) => call<EntryExtra>(`entities/${id(entryId)}/extra${locale ? `?${new URLSearchParams({ locale })}` : ""}`),
    entryExtraAct: (entryId, action, value, locale) => post<EntryExtra>(`entities/${id(entryId)}/extra`, { action, value, locale }),
    // a post, so what is typed stays out of URLs and logs
    suggest: (field, value, locale, signal) => call<FieldSuggestions>("extra/suggest", { method: "POST", body: JSON.stringify({ field, value, locale }), signal }),
    entity: (entityId) => call<EntityDetail>(`entities/${id(entityId)}`),
    find: (q, limit = 10, signal) => call<FindHit[]>(`find?${new URLSearchParams({ q, limit: String(limit) })}`, { signal }),
    gaps: () => call<Gap[]>("gaps"),
    detailGaps: () => call<DetailGap[]>("detail-gaps"),
    entities: () => call<EntitySummary[]>("entities"),
    changes: (limit = 40) => call<Change[]>(`changes?limit=${limit}`),
    notes: (kind, status, ready = false) => call<NoteRow[]>(`notes?${new URLSearchParams({ kind, ...(status ? { status } : {}), ...(ready ? { ready: "1" } : {}) })}`),
    todoGraph: () => call<TodoGraph>("todo-graph"),
    taskCounts: async (eventIds) => (eventIds.length ? call<Record<string, number>>(`task-counts?${new URLSearchParams({ ids: eventIds.join(",") })}`) : {}),
    // A self-hosted install has no plan and no write quota, so there is nothing to show.
    limits: async () => null,
    usageReport: (days = 30) => call<UsageReport>(`usage?days=${days}`),
    tree: (entityId) => call<PageTree>(`tree/${id(entityId)}`),
    flagDetail: (eventId, question) => post(`events/${id(eventId)}/detail-flag`, { question }),
    markDate: (eventId, date_status) => post(`events/${id(eventId)}/date-status`, { date_status }),
    revert: (change) => post(`changes/${change}/revert`),
    removeEvent: (eventId) => send("DELETE", `events/${id(eventId)}`, {}),
    addEvent: (e) => post("events", e),
    addJournal: (text, day, detail) => post("events", { kind: "journal", title: text, start: day, ...(detail ? { detail } : {}) }),
    editEvent: (eventId, changes) => send("PATCH", `events/${id(eventId)}`, changes),
    addEntity: (e) => post("entities", e),
    removeEntity: (entityId) => send("DELETE", `entities/${id(entityId)}`, {}),
    editEntity: (entityId, changes) => send("PATCH", `entities/${id(entityId)}`, changes),
    claimTodo: (entityId, by) => post(`entities/${id(entityId)}/claim`, { by }),
  };
}

