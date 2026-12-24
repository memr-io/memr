// A fixture-backed stand-in for a data client, so the app can be driven in a browser with no service behind it.
// Used only by the harness (entry-mock.ts); not part of the app bundle.
import { ApiError, type EntityDetail, type Limits, type NoteRow, type PageTree, type TodoGraph, type TreeNode } from "../../src/lib/api.js";
import { FIXTURE, type Note } from "./tasks-fixture.js";

const notes: Note[] = structuredClone(FIXTURE);
// Lanes can be added, renamed, recolored, reordered, hidden and deleted, so the new app's Settings can be tested.
let LANES = ["life", "education", "career", "home", "travel"].map((key) => ({ key, label: key[0].toUpperCase() + key.slice(1), color: null as string | null, hidden: false, builtin: true }));
/** Old ids of renamed entries, as the service keeps them: an old id still finds the entry. */
const renamed = new Map<string, string>();
const byId = (id: string) => { const now = renamed.get(id) ?? id; return notes.find((n) => n.id === now); };
/** As the server: each [[target]] (lowercased) to the note whose id it is, or the one note with that title, else null. */
const mentionsIn = (text: string) => Object.fromEntries([...text.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]+)?\]\]/g)].map(([, raw]) => {
  const t = raw.trim();
  const named = notes.filter((c) => c.name.toLowerCase() === t.toLowerCase());
  const hit = byId(t) ?? (named.length === 1 ? named[0] : null);
  return [t.toLowerCase(), hit ? { id: hit.id, kind: hit.kind, title: hit.name } : null];
}));
const status = (n: Note) => n.status ?? (n.kind === "todo" ? "open" : null);
const ref = (id: string) => { const n = byId(id); return n ? { id: n.id, name: n.name, status: status(n) ?? "open" } : null; };
const openBlockers = (n: Note) => (n.blocked_by ?? []).map(ref).filter((r): r is NonNullable<typeof r> => !!r && r.status === "open");
const parentOf = (n: Note) => { const p = n.parent ? byId(n.parent) : null; return p ? { id: p.id, name: p.name, kind: p.kind } : null; };
const row = (n: Note): NoteRow => ({
  id: n.id, kind: n.kind, name: n.name, snippet: (n.detail ?? "").slice(0, 160), status: status(n), due: n.due ?? null, assignee: n.assignee ?? null,
  tags: n.tags ?? null, meta: { ...(n.status ? { status: n.status } : {}), ...(n.due ? { due: n.due } : {}), ...(n.assignee ? { assignee: n.assignee } : {}) },
  blocked_by: openBlockers(n).map((b) => ({ id: b.id, name: b.name })), subkind: n.subkind ?? null, project: parentOf(n), updated: n.updated ?? "2026-11-27T20:00:00Z",
});
// -- fault injection ----------------------------------------------------------------
// window.__mock (set up before the app runs, e.g. from Playwright's addInitScript via window.__mockInit) shapes every call:
//   faults["notes"] / faults["notes:todo"] = { ms?: number; hang?: boolean; fail?: number | true; message?: string }
//   `ms` is the latency (a list gives one latency per call, then the default 30ms: [1200] slows only the next call), `hang` never answers, `fail` rejects that many times (true: always). A key with an argument
//   ("notes:todo", "range:life") wins over the bare method name. Method "*" applies to every call without its own entry.
//   __mock.emit() plays a Realtime change; __mock.mutate(fn) edits the sample data (then emit() to announce it).
export interface Fault { ms?: number | number[]; hang?: boolean; fail?: number | true; message?: string }
const faults: Record<string, Fault> = {};
const mockApi = {
  faults,
  emit() { liveHandler?.(); },
  mutate(fn: (notes: Note[]) => void) { fn(notes); },
  /** Names of the methods called so far, with the time (ms since page start). */
  calls: [] as [string, number][],
  /** Calls started but not yet answered (a hung request stays here). */
  inflight: 0,
};
Object.assign((window as any).__mock ??= {}, mockApi, (window as any).__mockInit ?? {});
const mock: typeof mockApi = (window as any).__mock;
let liveHandler: (() => void) | null = null;

async function gate<T>(name: string, arg: string | undefined, make: () => T): Promise<Awaited<T>> {
  const f = (arg !== undefined ? mock.faults[`${name}:${arg}`] : undefined) ?? mock.faults[name] ?? mock.faults["*"] ?? {};
  mock.inflight++;
  try {
    if (f.hang) await new Promise(() => {});
    await new Promise((r) => setTimeout(r, Array.isArray(f.ms) ? (f.ms.shift() ?? 30) : f.ms ?? 30));
    if (f.fail === true || (typeof f.fail === "number" && f.fail > 0)) {
      if (typeof f.fail === "number") f.fail--;
      throw new ApiError(500, [f.message ?? `${name} failed (injected)`]);
    }
    return await make();
  } finally { mock.inflight--; }
}
const delay = <T,>(v: T) => Promise.resolve(v); // the latency now lives in gate()

const impl = {
  async lanes() { return delay(LANES.map((l, position) => ({ ...l, position }))); },
  async manifest() { return delay({ lanes: [...new Set([...EV.values()].map((e) => e.lane as string))].map((lane) => ({ lane, count: [...EV.values()].filter((e) => e.lane === lane).length })), span: { from: ((window as any).__mockInit?.noBorn ? "2009-06-15" : "1987-08-21"), to: "2026-11-28" }, chapters: [], counts: { events: 6, needs_date: 0, needs_detail: 0, undated: 0, entities: 0 } }); },
  async limits(): Promise<Limits> { return delay({ plan: "personal", state: "active", write_cap_month: 5000, writes_this_month: 177, writes_left: 4823, writes_reset: "2026-12-01", allowed_kinds: ["all"], kind_caps: {}, kind_counts: {}, embeddings: true }); },
  async namespaces() { return delay([{ id: "n1", name: "Acme", kind: "shared", scoped: false, plan: "personal", role: "owner", state: "active", active: true }]); },
  async namespaceAllowance() { return delay({ plan: "personal", cap: 1, owned: 1, canAdd: false }); },
  async notes(kind: string, st?: string): Promise<NoteRow[]> {
    const want = kind === "todo" && st ? st.split(",") : null;
    return delay(notes.filter((n) => n.kind === kind && (!want || want.includes(status(n) ?? "open") || (want.includes("expired") && false))).map(row));
  },
  async todoGraph(): Promise<TodoGraph> {
    const todos = notes.filter((n) => n.kind === "todo" && ["open", "done"].includes(status(n) ?? "open"));
    const ids = new Set(todos.map((t) => t.id));
    return delay({
      nodes: todos.map((t) => ({ id: t.id, name: t.name, status: status(t) ?? "open", assignee: t.assignee ?? null, due: t.due ?? null })),
      edges: todos.flatMap((t) => (t.blocked_by ?? []).filter((b) => ids.has(b)).map((b) => ({ from: t.id, to: b }))),
    });
  },
  async entity(id: string): Promise<EntityDetail> {
    const n = byId(id); if (!n) throw new ApiError(404, [`Not found: ${id}`]);
    const todos = n.kind === "project" ? notes.filter((c) => c.parent === n.id && c.kind === "todo").map((c) => ref(c.id)!) : undefined;
    const refs = n.kind === "todo" ? { blockers: (n.blocked_by ?? []).map(ref).filter(Boolean), blocks: notes.filter((c) => c.blocked_by?.includes(n.id)).map((c) => ref(c.id)), blocked_by: n.blocked_by ?? [], project: parentOf(n) } : {};
    return delay({
      id: n.id, kind: n.kind, name: n.name, subkind: n.subkind ?? null, detail: n.detail ?? "", importance: 6, confidence: "confirmed", source: "", visibility: "private", sensitive: false,
      meta: { ...(n.status ? { status: n.status } : {}), ...(n.tags ? { tags: n.tags } : {}), ...(n.due ? { due: n.due } : {}), ...(n.assignee ? { assignee: n.assignee } : {}) }, events: byStart([...EV.values()].filter((e) => e.links.some((l: any) => l.entity_id === n.id))), mentions: mentionsIn(n.detail ?? ""), backlinks: notes.filter((c) => (c.detail ?? "").includes(`[[${n.name}]]`)).map((c) => ({ id: c.id, kind: c.kind, title: c.name })),
      ...refs, ...(todos ? { todos } : {}),
    } as unknown as EntityDetail);
  },
  async tree(rootId: string): Promise<PageTree> {
    const root = byId(rootId)!; const ancestors: PageTree["ancestors"] = [];
    for (let p = root.parent ? byId(root.parent) : null; p; p = p.parent ? byId(p.parent) : null) ancestors.unshift({ id: p.id, kind: p.kind, name: p.name });
    const rank = (n: TreeNode) => (n.kind !== "todo" ? 0 : n.status === "open" ? 1 : 2);
    const build = (id: string): TreeNode[] => notes.filter((n) => n.parent === id).map((n) => ({ id: n.id, kind: n.kind, name: n.name, status: n.kind === "todo" ? status(n) : null, due: n.due ?? null, assignee: n.assignee ?? null, subkind: n.subkind ?? null, children: build(n.id) }))
      .sort((a, b) => rank(a) - rank(b) || (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.name.localeCompare(b.name));
    return delay({ ancestors, children: build(root.id) });
  },
  async taskCounts() { return delay({}); },
  async editEntity(id: string, changes: Record<string, any>) {
    const n = byId(id)!; const m = changes.meta ?? {}; (mock as any).lastEdit = changes;
    if (m.status) n.status = m.status; if ("due" in m) n.due = m.due; if ("assignee" in m) n.assignee = m.assignee; if (changes.detail !== undefined) n.detail = changes.detail;
    if ("subkind" in changes) n.subkind = changes.subkind ?? undefined; if (m.tags) n.tags = m.tags;
    if (changes.name && changes.name !== n.name) {
      // A new name is a new id (kind:slug), as on the service; the old id keeps working.
      n.name = changes.name;
      const now = `${n.id.split(":")[0]}:${changes.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
      if (now !== n.id && !byId(now)) {
        for (const c of notes) { if (c.parent === n.id) c.parent = now; if (c.blocked_by) c.blocked_by = c.blocked_by.map((b) => (b === n.id ? now : b)); }
        for (const [o, v] of renamed) if (v === n.id) renamed.set(o, now);
        renamed.set(n.id, now); n.id = now;
      }
    }
    return impl.entity(n.id);
  },
  async addEntity(e: { kind: string; name: string; detail?: string; meta?: Record<string, any>; subkind?: string; parent_id?: string }) {
    const id = `${e.kind}:${e.name.toLowerCase().replace(/\W+/g, "-")}`; notes.push({ id, kind: e.kind, name: e.name, detail: e.detail, subkind: e.subkind, parent: e.parent_id, status: e.meta?.status, due: e.meta?.due, assignee: e.meta?.assignee, tags: e.meta?.tags }); return delay({ id });
  },
  async find(q: string) {
    const has = (s: string) => s.toLowerCase().includes(q.toLowerCase());
    // as the service: the line of the text that says it, as the sample (the real one cuts a window around it)
    return delay(notes.filter((n) => has(n.name)).slice(0, 8).map((n) => ({ id: n.id, kind: n.kind, title: n.name, summary: (n.detail ?? "").split("\n")[0].slice(0, 200), lane: "", importance: 6, start: null, end: null, snippet: (n.detail ?? "").split("\n").find(has) ?? "" })));
  },
};
// Every call is recorded on window.__mock.calls (name, time), and goes through gate(): latency, hang, failure.
const calls = mock.calls;
const NO_BORN = !!(window as any).__mockInit?.noBorn; // a life with no birth date recorded
const ALL_EVENTS = [
  ["ev:born", "life", "Born", "1987-08-21", 9], ["ev:school", "education", "Started school", "1993-09-01", 6], ["ev:first-job", "career", "First job", "2009-06-15", 7],
  ["ev:move", "home", "Moved to Raleigh", "2014-03-01", 6], ["ev:memr", "career", "Started at Acme", "2026-05-01", 8], ["ev:trip", "travel", "Trip to Lisbon", "2027-02-10", 5],
] as const;
const EVENTS = ALL_EVENTS.filter((e) => !(NO_BORN && e[0] === "ev:born"));
const eventRow = ([id, lane, title, start, importance]: (typeof EVENTS)[number]) => ({
  id, parent_id: null, lane, level: importance >= 8 ? 1 : 2, importance, title, summary: "", start, start_precision: "day", end: null, end_precision: null, ongoing: false,
  date_status: "good_enough", status: "confirmed", confidence: "confirmed", visibility: "private", sensitive: false, private: false,
});
// Events can be added, edited and removed, so the new app's editors can be tested end to end.
const EV = new Map<string, any>(EVENTS.map((e) => [e[0], { ...eventRow(e), detail: "", source: "", meta: {}, links: [] }]));
// More events a test seeds (window.__mockInit.events: rows with id, lane, title, start and any other fields to override).
for (const x of ((window as any).__mockInit?.events ?? []) as Record<string, any>[]) {
  EV.set(x.id, { ...eventRow([x.id, x.lane ?? "life", x.title, x.start, x.importance ?? 5] as never), detail: "", source: "", meta: {}, links: [], ...x });
}
// More notes a test seeds (window.__mockInit.notes): the fixture has no person, place or org.
for (const n of ((window as any).__mockInit?.notes ?? []) as typeof notes) notes.push(n);
// as the service sends the events of an entry and those inside an event: oldest first, those with no date last
const byStart = (es: any[]) => es.sort((a, b) => (a.start ?? "9999").localeCompare(b.start ?? "9999"));
const suggestAsked: string[] = []; // what the field asked for, read by the tests through window.__suggestAsked
(globalThis as { __suggestAsked?: string[] }).__suggestAsked = suggestAsked;
const filled: [string, string][] = []; // entries filled in by a suggestion's action, read through window.__filled
(globalThis as { __filled?: [string, string][] }).__filled = filled;
let entryExtraNow = { lines: ["Extra entry line"], credit: [{ text: "Entry credit", url: "https://example.org/entry" }], actions: [{ id: "look", label: "Look up", input: "A name", suggest: "names" }, { id: "clear", label: "Clear it" }] as { id: string; label: string; input?: string; value?: string; suggest?: string }[] };
const evSlug = (t: string) => `ev:${t.toLowerCase().replace(/\W+/g, "-")}`;
const mockExtra = {
  async range(q: { from: string; to: string; min_importance: number; lanes: string[] }) {
    // as memrd answers: every event that overlaps the range (one still going on counts until today and beyond)
    return [...EV.values()].filter((e) => e.start && e.start <= q.to && (e.ongoing || (e.end ?? e.start) >= q.from) && e.importance >= (q.min_importance ?? 1) && (!q.lanes?.length || q.lanes.includes(e.lane)))
      .sort((a, b) => a.start.localeCompare(b.start)).map(({ detail, source: _s, meta, links: _l, ...row }) => ({ ...row, ...(meta?.picture ? { picture: meta.picture.path } : {}), ...(row.importance === 0 && detail ? { detail } : {}) }));
  },
  async event(id: string) {
    const e = EV.get(id); if (!e) throw new ApiError(404, [`Not found: ${id}`]);
    return delay({ ...e, links: e.links.map((l: any) => ({ ...l, name: byId(l.entity_id)?.name ?? l.entity_id })), children: byStart([...EV.values()].filter((c) => c.parent_id === id)), tasks: [], mentions: {}, backlinks: [] });
  },
  // Extra lines for one event only (with a credit link), so a test sees the slot filled and every other card without it.
  async eventExtra(id: string, locale?: string) {
    if (!EV.has(id)) throw new ApiError(404, [`Not found: ${id}`]);
    return delay(id === "ev:move" ? { lines: [`Extra line (${locale ?? "no locale"})`], credit: [{ text: "Credit here", url: "https://example.org/" }] } : { lines: [], credit: [] });
  },
  // Extra lines and actions for one entry only: a field that offers a choice, a choice that answers with a note.
  async entryExtra(id: string, locale?: string) {
    if (!byId(id)) throw new ApiError(404, [`Not found: ${id}`]);
    return delay(id === "todo:beta-list" ? { ...entryExtraNow, lines: [`${entryExtraNow.lines[0]} (${locale ?? "no locale"})`] } : { lines: [], credit: [] });
  },
  async entryExtraAct(id: string, action: string, value?: string) {
    // a place added from a suggestion in the event editor is filled in by the suggestion's action
    if (id.startsWith("place:") && action === "fill") { filled.push([id, value ?? ""]); return delay({ lines: [`Filled from ${value}`], credit: [] }); }
    if (id !== "todo:beta-list") throw new ApiError(400, ["There is nothing to do here."]);
    if (action === "look" && value === "nothing") throw new ApiError(400, [`Nothing called "${value}".`]);
    if (action === "look" && /-\d$/.test(value ?? "")) { entryExtraNow = { ...entryExtraNow, lines: [`Picked ${value}`] }; return delay({ ...entryExtraNow, note: `Now ${value}.` }); } // a suggestion
    if (action === "look") return delay({ ...entryExtraNow, actions: [...entryExtraNow.actions, { id: "pick", label: `Use ${value} one`, value: `${value}-1` }, { id: "pick", label: `Use ${value} two`, value: `${value}-2` }] });
    if (action === "pick") { entryExtraNow = { ...entryExtraNow, lines: [`Picked ${value}`] }; return delay({ ...entryExtraNow, note: `Now ${value}.` }); }
    throw new ApiError(400, ["Unknown action."]);
  },
  // Suggestions for the "names" field: three for anything typed, none for "zzz". For "place" (the event editor's link
  // picker): two to add, or the person's own place when one has that name, with a credit.
  async suggest(field: string, value: string) {
    suggestAsked.push(value);
    if (field === "place" && /^portl/i.test(value)) {
      const suggestions = ["Portland, Oregon", "Portland, Maine"].map((label) => {
        const mine = notes.find((n) => n.kind === "place" && n.name === label);
        return mine ? { label, value: label, entry: mine.id } : { label, value: label, act: "fill" };
      });
      return delay({ suggestions, credit: [{ text: "Suggested by the deployment", url: "https://example.org/credit" }] });
    }
    if (field !== "names" || value.startsWith("zzz")) return delay({ suggestions: [] });
    return delay({ suggestions: [1, 2, 3].map((i) => ({ label: `${value} town ${i}`, value: `${value}-${i}` })) });
  },
  async addEvent(e: Record<string, any>) {
    if (!e.title) throw new ApiError(400, ["title is required"]);
    const id = evSlug(e.title);
    EV.set(id, { ...eventRow([id, "life", "", "", 5] as never), start: null, ...e, id, source: e.source ?? "from-you", meta: {}, links: e.links ?? [], detail: e.detail ?? "" });
    return delay({ id });
  },
  async addJournal(text: string, day: string, detail?: string) { return mockExtra.addEvent({ title: text, start: day, detail, importance: 0, lane: "life" }); },
  async editEvent(id: string, changes: Record<string, any>) {
    const e = EV.get(id); if (!e) throw new ApiError(404, [`Not found: ${id}`]);
    Object.assign(e, changes);
    return mockExtra.event(id);
  },
  async removeEvent(id: string) { EV.delete(id); return delay({ id }); },
  // Pictures, for events: kept as a data URL in the event's meta.
  async setPicture(id: string, file: Blob) {
    const e = EV.get(id); if (!e) throw new ApiError(404, [`Not found: ${id}`]);
    const url = await new Promise<string>((ok) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.readAsDataURL(file); });
    e.meta = { ...e.meta, picture: { path: url, mime: file.type, bytes: file.size } }; return delay(undefined);
  },
  async removePicture(id: string) { const e = EV.get(id); if (e) { const { picture: _p, ...rest } = e.meta; e.meta = rest; } return delay(undefined); },
  async pictureUrl(path: string) { return delay(path); },
  async addLane(label: string, color?: string | null) {
    const key = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (LANES.some((l) => l.key === key)) throw new ApiError(400, [`A lane called ${label} already exists`]);
    LANES.push({ key, label, color: color ?? null, hidden: false, builtin: false }); return delay(undefined);
  },
  async updateLane(key: string, changes: { label?: string; color?: string | null; hidden?: boolean }) { Object.assign(LANES.find((l) => l.key === key)!, changes); return delay(undefined); },
  async reorderLanes(keys: string[]) { LANES = keys.map((k) => LANES.find((l) => l.key === k)!); return delay(undefined); },
  async deleteLane(key: string) {
    if (LANES.find((l) => l.key === key)?.builtin) throw new ApiError(400, ["Built-in lanes can only be hidden"]);
    LANES = LANES.filter((l) => l.key !== key); return delay(undefined);
  },
  async gaps() { return []; }, async detailGaps() { return []; }, async changes() { return (window as any).__mockInit?.changes ?? []; },
  async entities() { return delay(notes.filter((n) => ["person", "place", "org"].includes(n.kind)).map((n) => ({ id: n.id, kind: n.kind, name: n.name, subkind: n.subkind ?? null }))); },
};
const all: Record<string, any> = { ...impl, ...mockExtra };
export const api: any = new Proxy(all, {
  get: (t, k: string) => {
    const f = k in t ? t[k] : async () => [];
    if (typeof f !== "function") return f;
    return (...a: unknown[]) => { calls.push([k, Math.round(performance.now())]); return gate(k, typeof a[0] === "string" ? a[0] : undefined, () => f(...a)); };
  },
});
/** Realtime stand-in: nothing arrives until a script calls window.__mock.emit(). */
export function watchEntries(onChange: () => void, _onState?: (state: "live" | "down") => void): void { liveHandler = onChange; }
export function invalidateData(): void {}

// -- overlay lanes (ext().overlays), offered when window.__mockInit.overlays is set ------------------------------------
type OLane = { id: string; label: string; group: string | null; color: string | null; added: boolean; shown: boolean; position: number | null; events: number };
const oLanes: OLane[] = [
  { id: "club:meets", label: "Meets", group: "Club", color: "#aa3300", added: true, shown: true, position: 0, events: 2 },
  { id: "archive:moments", label: "Moments", group: "Archive", color: "#3355aa", added: false, shown: false, position: null, events: 1 },
];
const oEvents: any[] = [
  { overlay: "club:meets", id: "ev:final", title: "The final", summary: "", importance: 8, start: "2014-07-13", start_precision: "day", end: null, end_precision: null, ongoing: false },
  { overlay: "club:meets", id: "ev:season", title: "The season", summary: "", importance: 6, start: "2010-03-01", start_precision: "day", end: "2010-11-30", end_precision: "day", ongoing: false },
  { overlay: "archive:moments", id: "ev:moment", title: "A moment", summary: "", importance: 9, start: "2000-01-01", start_precision: "day", end: null, end_precision: null, ongoing: false },
];
export const overlays: import("../../src/lib/host").Overlays = {
  list: () => gate("overlays", undefined, () => oLanes.map((l) => ({ ...l }))),
  set: (id: string, c: { shown?: boolean; position?: number; color?: string | null }) => gate("setOverlay", id, () => {
    const l = oLanes.find((x) => x.id === id);
    if (!l) throw new Error("No such lane.");
    if (!l.added) Object.assign(l, { added: true, shown: true, position: oLanes.filter((x) => x.added).length });
    if (c.shown !== undefined) l.shown = c.shown;
    if (c.position !== undefined) l.position = c.position;
    if (c.color !== undefined) l.color = c.color;
  }),
  remove: (id: string) => gate("removeOverlay", id, () => { const l = oLanes.find((x) => x.id === id); if (l) Object.assign(l, { added: false, shown: false, position: null }); }),
  events: (q: { from: string; to: string; min_importance: number }) => gate("overlayEvents", undefined, () => oEvents
    .filter((e) => oLanes.some((l) => l.id === e.overlay && l.added && l.shown))
    .filter((e) => e.importance >= q.min_importance && (e.end ?? e.start) >= q.from && e.start <= q.to)
    .map((e) => { const l = oLanes.find((x) => x.id === e.overlay)!; return { ...e, label: l.label, color: l.color }; })),
};
