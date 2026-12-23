// The to-do and page lists without their drawing: loading a view's data and working out what it shows. No DOM and no HTML,
// so the new app (app/) shares it with notes-view.ts, which draws it.
import { nestProjects, pickRoles, withoutRoles, type ProjectNode, type ShownRole } from "./projects.js";
import { PAGE_KINDS, type Place, type TodoView } from "./nav.js";
import { ApiError } from "./api.js";
import { withTimeout } from "./net.js";
import type { EntityDetail, Limits, NoteRow, PageTree, TodoGraph, TreeNode } from "./api.js";

export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** What a view needs to know about where it is. A subset of Nav plus the two facts about the build. */
export interface NotesSpec {
  place: Place;
  todoView: TodoView;
  todoWho: string;
  treeShowDone: boolean;
  pageId: string | null;
  /** The Pages mode (main view) rather than the Timeline's side panel. */
  tasksMode: boolean;
  /** The hosted app: the plan bar and pictures. */
  hosted: boolean;
}

/** The slice of the client this needs; the real `api` fits it. */
export interface NotesApi {
  notes(kind: string, status?: string): Promise<NoteRow[]>;
  todoGraph(): Promise<TodoGraph>;
  limits(): Promise<Limits | null>;
  entity(id: string): Promise<EntityDetail>;
  tree(rootId: string): Promise<PageTree>;
}

export interface NotesData {
  /** To-dos (My to-dos, a page's Open/Plan/Done) or pages (the outline). */
  rows: NoteRow[];
  graph: TodoGraph | null;
  limits: Limits | null;
  /** The outline: the open to-dos, for each page's count. */
  openTodos: NoteRow[];
  /** The open page (null: none open, or `gone`). */
  scope: EntityDetail | null;
  /** The page was asked for but no longer exists (a 404; any other failure throws instead). */
  gone: boolean;
  tree: PageTree | null;
  roleText: Map<string, EntityDetail>;
}

/** Which of the six assignee colors a name gets (the same name always the same one; no name is special). */
export const whoColor = (name: string): number => { let h = 0; for (const ch of name.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h % 6; };

// -- 1. load ---------------------------------------------------------------------------

/** The last plan limits seen, so a slow plan lookup never holds the list back; the bar shows the last known state until it answers. */
let lastLimits: Limits | null = null;
let lastLimitsSig = "";
let SOFT_MS = 4000;
/** For tests: shorten the wait for best-effort parts. */
export const setSoftTimeouts = (ms: number) => { SOFT_MS = ms; };

/** An extra the page can do without: if it fails or is slow the page is drawn without it, never blocked on it. */
const soft = <T,>(p: Promise<T>, fallback: T, ms = SOFT_MS): Promise<T> => withTimeout(p, ms).catch(() => fallback);

/** Every page of every kind, and the open to-dos (for the counts): what the outline and the sidebar draw. A kind that fails is left out. */
export async function loadPages(api: Pick<NotesApi, "notes">): Promise<{ pages: NoteRow[]; openTodos: NoteRow[] }> {
  const [lists, openTodos] = await Promise.all([
    Promise.all(PAGE_KINDS.map((k) => api.notes(k).catch((e) => { if (k === "project") throw e; return [] as NoteRow[]; }))),
    soft(api.notes("todo", "open,in_progress"), [] as NoteRow[]),
  ]);
  return { pages: lists.flat(), openTodos };
}

/** The ids of everything nested under a page, at any depth. */
const descendants = (nodes: TreeNode[], into = new Set<string>()): Set<string> => {
  for (const n of nodes) { into.add(n.id); descendants(n.children, into); }
  return into;
};

/**
 * Fetch a view's data. The list itself (and a page's own record) must arrive, or this throws (the caller shows an error with
 * Retry); the rest (to-do chain, plan bar, tree, working notes) is best effort and bounded in time.
 * `onLateLimits` runs if the plan lookup answers after the page was drawn without it.
 */
export async function loadNotesData(api: NotesApi, spec: NotesSpec, onLateLimits?: () => void): Promise<NotesData> {
  const outline = spec.place === "pages" && !spec.pageId;
  const limitsP = api.limits().catch(() => lastLimits);
  let drawn = false; // the page has been handed back: a plan answer after this is late
  void limitsP.then((l) => {
    const sig = JSON.stringify(l);
    if (sig === lastLimitsSig) return;
    lastLimits = l;
    lastLimitsSig = sig;
    if (drawn) onLateLimits?.(); // the page went out without the plan bar (or with an old one): draw it once the answer is in
  });
  if (outline) {
    const [{ pages, openTodos }, limits] = await Promise.all([loadPages(api), soft(limitsP, lastLimits, Math.min(1500, SOFT_MS))]);
    drawn = true;
    return { rows: pages, graph: null, limits, openTodos, scope: null, gone: false, tree: null, roleText: new Map() };
  }
  const todoList = spec.todoView !== "tree";
  const scopeP: Promise<EntityDetail | "gone" | null> = spec.pageId
    ? api.entity(spec.pageId).catch((e) => { if (e instanceof ApiError && e.status === 404) return "gone" as const; throw e; })
    : Promise.resolve(null);
  const [rows, graph, limits, scope, tree] = await Promise.all([
    todoList ? api.notes("todo", spec.todoView === "done" ? "done,archived" : "open,in_progress,expired") : Promise.resolve([] as NoteRow[]),
    todoList && spec.todoView !== "done" ? soft(api.todoGraph(), null as TodoGraph | null) : Promise.resolve(null),
    soft(limitsP, lastLimits, Math.min(1500, SOFT_MS)),
    scopeP,
    // The page's place in the hierarchy: the pages above it (for the trail) and everything nested below it.
    spec.pageId ? soft(api.tree(spec.pageId), null as PageTree | null) : Promise.resolve(null as PageTree | null),
  ]);
  drawn = true;
  if (scope === "gone") return { rows, graph, limits, openTodos: [], scope: null, gone: true, tree: null, roleText: new Map() };
  // The page's working notes (rules, decisions, log) are notes inside it; their text goes on the page itself.
  const roleText = new Map<string, EntityDetail>();
  if (scope && tree) {
    await Promise.all(Object.values(pickRoles(tree.children)).map(async (n) => {
      try { roleText.set(n.id, await withTimeout(api.entity(n.id), SOFT_MS)); } catch { /* shown without its text */ }
    }));
  }
  return { rows, graph, limits, openTodos: [], scope, gone: false, tree, roleText };
}

// -- 2. derive -------------------------------------------------------------------------

/** Who waits on whom among the open to-dos: each one's step (0 can start now), and everything above or below it. */
export function analyseTodos(g: TodoGraph) {
  const open = new Set(g.nodes.filter((n) => n.status === "open" || n.status === "in_progress").map((n) => n.id));
  const needs = new Map<string, string[]>();
  const unlocks = new Map<string, string[]>();
  for (const e of g.edges) {
    if (!open.has(e.from) || !open.has(e.to)) continue; // a done blocker no longer holds anything up
    needs.set(e.from, [...(needs.get(e.from) ?? []), e.to]);
    unlocks.set(e.to, [...(unlocks.get(e.to) ?? []), e.from]);
  }
  const level = new Map<string, number>();
  const stepOf = (id: string, path: Set<string>): number => {
    const known = level.get(id);
    if (known !== undefined) return known;
    if (path.has(id)) return 0; // the server refuses cycles; never loop if one slips in
    path.add(id);
    const step = (needs.get(id) ?? []).reduce((most, b) => Math.max(most, stepOf(b, path) + 1), 0);
    path.delete(id);
    level.set(id, step);
    return step;
  };
  for (const id of open) stepOf(id, new Set());
  const reach = (start: string, adj: Map<string, string[]>) => {
    const seen = new Set<string>();
    const stack = [...(adj.get(start) ?? [])];
    while (stack.length) {
      const next = stack.pop()!;
      if (seen.has(next)) continue;
      seen.add(next);
      stack.push(...(adj.get(next) ?? []));
    }
    seen.delete(start);
    return [...seen];
  };
  const names = new Map(g.nodes.map((n) => [n.id, n.name]));
  return {
    level,
    isOpen: (id: string) => open.has(id),
    name: (id: string) => names.get(id) ?? id,
    upstream: (id: string) => reach(id, needs),
    downstream: (id: string) => reach(id, unlocks),
  };
}

export type NotesBody =
  | { type: "tree"; nodes: TreeNode[] }
  | { type: "empty"; text: string }
  | { type: "plan"; steps: { n: number; rows: NoteRow[] }[] }
  | { type: "open"; taken: NoteRow[]; ready: NoteRow[]; later: NoteRow[]; waiting: NoteRow[] }
  | { type: "pages"; nodes: ProjectNode[] }
  | { type: "list"; rows: NoteRow[] };

/** Everything the view shows, worked out: no HTML, no DOM. */
export interface NotesView {
  place: Place;
  /** The outline of all pages. */
  isOutline: boolean;
  scope: EntityDetail | null;
  tree: PageTree | null;
  limits: Limits | null;
  today: string;
  /** The rows after the page filter (what a row lookup should know about). */
  rows: NoteRow[];
  expired: NoteRow[];
  body: NotesBody;
  /** Per row id: how many open to-dos wait on it, directly or further down the chain. */
  unlocks: Map<string, number>;
  whos: string[];
  whoChips: [string, string, number][];
  addWho: string;
  /** The page kinds the plan lets this person add. */
  addKinds: string[];
  roleNodes: Partial<Record<ShownRole, TreeNode>>;
  roleText: Map<string, EntityDetail>;
}

/** The page kinds that can be added: those the plan allows (all of them on the self-hosted service). Never a memory: old ones are still
 * shown, but the database takes no new ones (a memory is an event). */
export function allowedPageKinds(limits: Limits | null): string[] {
  const allowed = limits?.allowed_kinds;
  const kinds = PAGE_KINDS.filter((k) => k !== "memory");
  if (!allowed || allowed.includes("all")) return kinds;
  return kinds.filter((k) => allowed.includes(k));
}

/** The pages as an outline: nested under their parents, each with its open to-dos counted (everything below included). */
export const outlineOf = (pages: NoteRow[], openTodos: NoteRow[]): ProjectNode[] =>
  nestProjects(pages.map((r) => ({ id: r.id, name: r.name, snippet: r.snippet, kind: r.kind, subkind: r.subkind ?? null, project: r.project })), openTodos.map((t) => t.project?.id));

/** A to-do's start date (the day it can be started), when it has one. */
export const startOf = (r: NoteRow): string | null => (typeof r.meta?.start === "string" && r.meta.start ? r.meta.start : null);

export function deriveNotes(data: NotesData, spec: NotesSpec, today: string): NotesView {
  const { todoView, todoWho } = spec;
  const isOutline = spec.place === "pages" && !spec.pageId;
  const { scope, tree, limits } = data;
  const roleNodes = scope && tree ? pickRoles(tree.children) : {};
  // A page's Open, Plan and Done views hold every to-do nested in it, at any depth (just its own, if the tree did not load).
  const inside = scope ? (tree ? descendants(tree.children) : null) : null;
  const rows = isOutline ? data.rows : scope ? data.rows.filter((r) => (inside ? inside.has(r.id) : r.project?.id === scope.id)) : data.rows;
  const chain = data.graph ? analyseTodos(data.graph) : null;
  const whoOf = (r: NoteRow) => (r.assignee ?? "").toLowerCase();
  const stepOf = (r: NoteRow) => chain?.level.get(r.id) ?? 0;
  const unlocksOf = (r: NoteRow) => chain?.downstream(r.id).length ?? 0;
  const unlocks = new Map(rows.map((r) => [r.id, unlocksOf(r)]));
  const byDue = (a: NoteRow, b: NoteRow) => (a.due ?? "9999").localeCompare(b.due ?? "9999");
  const byName = (a: NoteRow, b: NoteRow) => a.name.localeCompare(b.name);
  // A start date after today keeps a to-do out of the ready list until then (a year or month counts from its first day).
  const startsLater = (r: NoteRow) => { const s = startOf(r); return s != null && s > today; };
  const todoRows = isOutline ? [] : rows;
  const byWho = todoWho ? todoRows.filter((r) => (todoWho === "none" ? !whoOf(r) : whoOf(r) === todoWho)) : todoRows;
  // Tasks of events that have passed need a decision, so they sit apart from the list that can be worked.
  const expired = !isOutline && todoView !== "done" && todoView !== "tree" ? byWho.filter((r) => r.status === "expired") : [];
  const visible = expired.length ? byWho.filter((r) => r.status !== "expired") : byWho;
  let body: NotesBody;
  if (isOutline) {
    const nodes = outlineOf(rows, data.openTodos);
    body = nodes.length ? { type: "pages", nodes } : { type: "empty", text: "No notes yet. A note holds to-dos and other notes: start one above." };
  } else if (scope && todoView === "tree") body = { type: "tree", nodes: withoutRoles(tree?.children ?? []) };
  else if (!visible.length && !expired.length) body = { type: "empty", text: todoView === "done" ? "Nothing finished yet." : scope ? "No open to-dos in this page." : "Nothing to do." };
  else if (todoView === "plan") {
    // The chain as steps: everything in a step can be done at the same time once the step before it is finished.
    const steps = new Map<number, NoteRow[]>();
    for (const r of visible) steps.set(stepOf(r), [...(steps.get(stepOf(r)) ?? []), r]);
    body = { type: "plan", steps: [...steps.keys()].sort((a, b) => a - b).map((n) => ({ n, rows: steps.get(n)!.sort((a, b) => unlocksOf(b) - unlocksOf(a) || byDue(a, b) || byName(a, b)) })) };
  } else if (todoView === "open") {
    // Ready work first (most unlocking first, then due date), then what starts later (soonest first); waiting work follows in
    // dependency order.
    const free = visible.filter((r) => r.status !== "in_progress" && !r.blocked_by?.length);
    body = {
      type: "open",
      // Taken work comes first: someone is on it, nobody else should start it.
      taken: visible.filter((r) => r.status === "in_progress").sort((a, b) => byName(a, b)),
      ready: free.filter((r) => !startsLater(r)).sort((a, b) => byDue(a, b) || unlocksOf(b) - unlocksOf(a) || byName(a, b)),
      later: free.filter(startsLater).sort((a, b) => (startOf(a) ?? "").localeCompare(startOf(b) ?? "") || byName(a, b)),
      waiting: visible.filter((r) => r.status !== "in_progress" && r.blocked_by?.length).sort((a, b) => stepOf(a) - stepOf(b) || byDue(a, b) || byName(a, b)),
    };
  } else body = { type: "list", rows: visible };
  const whoCount = (w: string) => todoRows.filter((r) => (w === "none" ? !whoOf(r) : whoOf(r) === w)).length;
  const whos = [...new Set(todoRows.map(whoOf).filter(Boolean))].filter((w) => whoCount(w) || w === todoWho);
  const whoChips = [["", "Everyone", todoRows.length], ...whos.map((w) => [w, cap(w), whoCount(w)]), ...(whoCount("none") ? [["none", "Unassigned", whoCount("none")]] : [])] as [string, string, number][];
  return {
    place: spec.place, isOutline, scope, tree, limits, today, rows, expired, body, unlocks, whos, whoChips,
    addWho: todoWho && todoWho !== "none" ? todoWho : "", addKinds: allowedPageKinds(limits), roleNodes, roleText: data.roleText,
  };
}


/** "just now", "12 min", "3 h", "2 d": how long ago an ISO time was. */
export function ago(iso: string, now = Date.now()): string {
  const ms = now - Date.parse(iso);
  if (!(ms >= 0)) return "just now";
  const m = Math.floor(ms / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`;
}

