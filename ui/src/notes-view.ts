// The Pages mode's main view, in three separable steps:
//   loadNotesData  fetch what the view needs (the only step that touches the network),
//   deriveNotes    work out what to show: grouping, ordering, counts (pure, no DOM),
//   renderNotes    turn that into HTML (pure, a string).
// Each can be tested on its own; main.ts only chooses when to run them and where to put the result.
//
// There are three places: My to-dos (every to-do, wherever it sits), the outline of all pages, and one page. A page is any note
// that is not a to-do (a project, a note, a memory...): its kind is only a label. A to-do is a page with a checkbox, so either
// can hold the other.
import { escapeHtml, plain, renderMarkdown } from "./markdown.js";
import { SHOWN_ROLES, lastLines, nestProjects, pickRoles, withoutRoles, type ProjectNode, type ShownRole } from "./projects.js";
import { PAGE_KINDS, type Place, type TodoView } from "./nav.js";
import { ApiError } from "./api.js";
import { PICTURE_MIMES, pictureHtml, pictureOf } from "./picture.js";
import { chevron, crumbsHtml } from "./crumbs.js";
import { caps } from "./host.js";
import { withTimeout } from "./net.js";
import type { Claim, EntityDetail, Limits, NoteRow, PageTree, TodoGraph, TreeNode } from "./api.js";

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

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** Which of the six assignee colors a name gets (the same name always the same one; no name is special). */
export const whoColor = (name: string): number => { let h = 0; for (const ch of name.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h % 6; };
export const whoTag = (name: string, esc: (s: string) => string): string => `<span class="who" data-who="${esc(name.toLowerCase())}" data-c="${whoColor(name)}">${esc(cap(name))}</span>`;
/** A page's kind as a quiet label. Projects are the usual container, so they go unlabelled in lists (`always` labels them too). */
export const kindTag = (kind: string, always = false): string => kind === "todo" || (kind === "project" && !always) ? "" : `<span class="kind-tag">${escapeHtml(kind)}</span>`;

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
  | { type: "open"; taken: NoteRow[]; ready: NoteRow[]; waiting: NoteRow[] }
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

/** The page kinds the plan allows (all of them on the self-hosted service). */
export function allowedPageKinds(limits: Limits | null): string[] {
  const allowed = limits?.allowed_kinds;
  if (!allowed || allowed.includes("all")) return [...PAGE_KINDS];
  return PAGE_KINDS.filter((k) => allowed.includes(k));
}

/** The pages as an outline: nested under their parents, each with its open to-dos counted (everything below included). */
export const outlineOf = (pages: NoteRow[], openTodos: NoteRow[]): ProjectNode[] =>
  nestProjects(pages.map((r) => ({ id: r.id, name: r.name, snippet: r.snippet, kind: r.kind, subkind: r.subkind ?? null, project: r.project })), openTodos.map((t) => t.project?.id));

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
  const todoRows = isOutline ? [] : rows;
  const byWho = todoWho ? todoRows.filter((r) => (todoWho === "none" ? !whoOf(r) : whoOf(r) === todoWho)) : todoRows;
  // Tasks of events that have passed need a decision, so they sit apart from the list that can be worked.
  const expired = !isOutline && todoView !== "done" && todoView !== "tree" ? byWho.filter((r) => r.status === "expired") : [];
  const visible = expired.length ? byWho.filter((r) => r.status !== "expired") : byWho;
  let body: NotesBody;
  if (isOutline) {
    const nodes = outlineOf(rows, data.openTodos);
    body = nodes.length ? { type: "pages", nodes } : { type: "empty", text: "No pages yet. A page holds to-dos, notes and other pages: start one above." };
  } else if (scope && todoView === "tree") body = { type: "tree", nodes: withoutRoles(tree?.children ?? []) };
  else if (!visible.length && !expired.length) body = { type: "empty", text: todoView === "done" ? "Nothing finished yet." : scope ? "No open to-dos in this page." : "Nothing to do." };
  else if (todoView === "plan") {
    // The chain as steps: everything in a step can be done at the same time once the step before it is finished.
    const steps = new Map<number, NoteRow[]>();
    for (const r of visible) steps.set(stepOf(r), [...(steps.get(stepOf(r)) ?? []), r]);
    body = { type: "plan", steps: [...steps.keys()].sort((a, b) => a - b).map((n) => ({ n, rows: steps.get(n)!.sort((a, b) => unlocksOf(b) - unlocksOf(a) || byDue(a, b) || byName(a, b)) })) };
  } else if (todoView === "open") {
    // Ready work first (most unlocking first, then due date); waiting work follows in dependency order.
    body = {
      type: "open",
      // Taken work comes first: someone is on it, nobody else should start it.
      taken: visible.filter((r) => r.status === "in_progress").sort((a, b) => byName(a, b)),
      ready: visible.filter((r) => r.status !== "in_progress" && !r.blocked_by?.length).sort((a, b) => byDue(a, b) || unlocksOf(b) - unlocksOf(a) || byName(a, b)),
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

// -- 3. render -------------------------------------------------------------------------

/** "just now", "12 min", "3 h", "2 d": how long ago an ISO time was. */
export function ago(iso: string, now = Date.now()): string {
  const ms = now - Date.parse(iso);
  if (!(ms >= 0)) return "just now";
  const m = Math.floor(ms / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`;
}

/** Who holds an in-progress to-do and since when, and a way to hand it back. A claim nobody renewed for 6 hours is flagged: the assistant probably died. */
export function claimHtml(c: Claim, id: string, now = Date.now()): string {
  const quiet = ago(c.seen ?? c.at, now);
  return `<div class="note-wait claim${c.stale ? " stale" : ""}"><span class="claim-line"><span class="claim-tag${c.stale ? " stale" : ""}" title="${escapeHtml(`Taken ${c.at}`)}">${escapeHtml(c.by || "someone")} · ${escapeHtml(ago(c.at, now))}</span>${c.stale ? `<span class="claim-warn">No sign of life for ${escapeHtml(quiet)}: it probably stopped.</span>` : ""}
    <button type="button" class="decide-btn" data-release="${escapeHtml(id)}" data-stale="${c.stale ? "1" : ""}">Release</button></span></div>`;
}

const rowHtml = (r: NoteRow, v: NotesView): string => {
  const { scope, today } = v;
  const whoOf = (x: NoteRow) => (x.assignee ?? "").toLowerCase();
  const done = r.status === "done" || r.status === "archived";
  const who = whoOf(r) ? whoTag(whoOf(r), escapeHtml) : "";
  const late = !done && r.status !== "expired" && r.due != null && r.due < today;
  const due = r.due ? `<span class="due${late ? " overdue" : ""}">${late ? "overdue " : "due "}${escapeHtml(r.due)}</span>` : "";
  const unlocks = !done ? v.unlocks.get(r.id) ?? 0 : 0;
  const tags = escapeHtml((r.tags ?? []).join(" · "));
  const blockers = r.blocked_by ?? [];
  const shown = blockers.slice(0, 2).map((b) => `<button type="button" class="note-ref" data-entity="${escapeHtml(b.id)}">${escapeHtml(plain(b.name))}</button>`).join("");
  const more = blockers.length > 2 ? `<span class="note-more">and ${blockers.length - 2} more</span>` : "";
  // Where it sits: shown in My to-dos, and on a page for a to-do nested deeper than the page itself.
  const where = r.project && r.project.id !== scope?.id ? `<button type="button" class="note-project" data-${r.project.kind === "event" ? "event" : "entity"}="${escapeHtml(r.project.id)}" title="In ${escapeHtml(plain(r.project.name))}">${escapeHtml(plain(r.project.name))}</button>` : "";
  const claim = r.status === "in_progress" && r.claimed ? claimHtml(r.claimed, r.id) : "";
  const decide = r.status === "expired"
    ? `<div class="note-wait decide"><span class="note-wait-label">Event passed</span>
          <button type="button" class="decide-btn" data-expired-act="done" data-id="${escapeHtml(r.id)}">Done</button>
          <button type="button" class="decide-btn" data-expired-act="archive" data-id="${escapeHtml(r.id)}">Archive</button>
          <button type="button" class="decide-btn danger" data-expired-act="delete" data-id="${escapeHtml(r.id)}">Delete</button></div>` : "";
  return `<li class="note-row${done ? " done" : ""}${blockers.length ? " is-blocked" : ""}">
      <input type="checkbox" data-note-toggle="${escapeHtml(r.id)}" aria-label="Done"${done ? " checked" : ""}>
      <div class="note-body">
        <div class="note-line"><button type="button" class="note-title" data-entity="${escapeHtml(r.id)}">${escapeHtml(plain(r.name))}</button>${r.status === "expired" ? '<span class="expired-tag">expired</span>' : ""}${who}${due}${unlocks ? `<span class="unlocks" title="Waiting on this, directly or further down the chain">unlocks ${unlocks}</span>` : ""}${where}</div>
        ${claim}
        ${decide}
        ${blockers.length ? `<div class="note-wait"><span class="note-wait-label">Waiting on</span>${shown}${more}</div>` : ""}
        ${tags ? `<div class="note-sub">${tags}</div>` : ""}
      </div></li>`;
};

/** How many rows a list section shows before "Show more", and how many more each press adds. */
export const ROW_PAGE = 100;
/** Rows shown so far in each section of the list on screen (by section key); cleared when another list opens. */
export const shownRows = new Map<string, number>();

const bodyHtml = (v: NotesView, spec: NotesSpec): string => {
  // A long section shows its first rows and a button for the next ones, so thousands of to-dos stay quick to draw.
  const list = (items: NoteRow[], key: string) => {
    const shown = shownRows.get(key) ?? ROW_PAGE;
    const left = items.length - shown;
    const more = left > 0 ? `<button type="button" class="secondary show-more" data-show-more="${escapeHtml(key)}">Show ${Math.min(left, ROW_PAGE)} more <span class="hint">${left} not shown</span></button>` : "";
    return `<ul class="rows notes">${items.slice(0, shown).map((r) => rowHtml(r, v)).join("")}</ul>${more}`;
  };
  const b = v.body;
  const cleanup = v.expired.length ? `<h3 class="note-group">Needs a decision <span class="count">${v.expired.length}</span></h3>
    <p class="meta">These belong to events that have passed and were never finished. Nothing is deleted for you: mark each done, archive it, delete it, or open its event to move the date.</p>${list(v.expired, "expired")}` : "";
  let content: string;
  if (b.type === "tree") content = treeHtml(b.nodes, v.today, spec.treeShowDone);
  else if (b.type === "empty") content = `<p class="meta empty-note">${b.text}</p>`;
  else if (b.type === "plan") {
    content = `<p class="meta">Work through the steps in order. Everything within a step can happen at the same time.</p>
      ${b.steps.map(({ n, rows }) => `<h3 class="note-group">Step ${n + 1} <span class="hint">${n === 0 ? "can start now" : `after step ${n}`}</span></h3>${list(rows, `step-${n}`)}`).join("")}`;
  } else if (b.type === "open") {
    content = `${b.taken.length ? `<h3 class="note-group">In progress <span class="count">${b.taken.length}</span></h3>${list(b.taken, "taken")}` : ""}
      ${b.ready.length ? `<h3 class="note-group">Ready to start <span class="count">${b.ready.length}</span></h3>${list(b.ready, "ready")}` : ""}
      ${b.waiting.length ? `<h3 class="note-group">Waiting on others <span class="count">${b.waiting.length}</span></h3>${list(b.waiting, "waiting")}` : ""}`;
  } else if (b.type === "pages") content = pageListHtml(b.nodes);
  else content = list(b.rows, "list");
  return cleanup ? cleanup + content : content;
};

/** The add form: a to-do (My to-dos), a to-do or page inside a page, or a page (the outline). */
function addFormHtml(v: NotesView): string {
  const page = v.scope;
  const kindOption = (k: string) => `<option value="${k}">${k === "todo" ? "To-do" : cap(k)}</option>`;
  if (v.place === "todos") {
    return `<form id="note-add" class="note-add" data-add="todo">
      <input name="name" placeholder="Add a to-do…" aria-label="To-do" autocomplete="off" required>
      <input name="assignee" list="add-assignees" value="${escapeHtml(v.addWho)}" placeholder="Unassigned" aria-label="Who does it" autocomplete="off" size="12"><datalist id="add-assignees">${v.whos.map((w) => `<option value="${escapeHtml(w)}">`).join("")}</datalist>
      <input type="date" name="due" aria-label="Due date">
      <button type="submit" class="primary">Add</button>
    </form>`;
  }
  const kinds = page ? ["todo", ...v.addKinds] : v.addKinds;
  return `<form id="note-add" class="note-add">
      <input name="name" placeholder="${page ? `Add a to-do or page to ${escapeHtml(plain(page.name))}` : "New page"}…" aria-label="Name" autocomplete="off" required>
      ${kinds.length > 1 ? `<select name="kind" aria-label="Add as">${kinds.map(kindOption).join("")}</select>` : `<input type="hidden" name="kind" value="${kinds[0] ?? "todo"}">`}
      <button type="submit" class="primary">Add</button>
    </form>`;
}

/** A page's own menu: the actions that are not reading (edit, picture, working notes, delete), out of the way. */
function pageMenuHtml(scope: EntityDetail, missingRoles: ShownRole[], pictures: boolean): string {
  const id = escapeHtml(scope.id);
  return `<details class="page-menu"><summary aria-label="Page actions" title="Page actions"><span aria-hidden="true">⋯</span></summary>
    <div class="page-menu-items" role="menu">
      <button type="button" role="menuitem" data-edit-entity="${id}">Edit</button>
      ${pictures ? `<button type="button" role="menuitem" data-picture-menu="${id}">${pictureOf(scope.meta) ? "Replace picture" : "Add picture"}</button>` : ""}
      ${pictures && pictureOf(scope.meta) ? `<button type="button" role="menuitem" data-picture-remove="${id}">Remove picture</button>` : ""}
      ${missingRoles.map((r) => `<button type="button" role="menuitem" data-add-role="${r}">Add ${escapeHtml(r === "log" ? "a log" : r)}<span class="menu-hint">${escapeHtml(ROLE_HELP[r])}</span></button>`).join("")}
      <button type="button" role="menuitem" class="danger" data-delete-entity="${id}">Delete</button>
    </div></details>`;
}

/** The view's HTML. */
export function renderNotes(v: NotesView, spec: NotesSpec): string {
  const { scope, tree, limits } = v;
  const { todoView, todoWho } = spec;
  const scopeMeta = (scope?.meta ?? {}) as { tags?: string[] };
  const missingRoles = SHOWN_ROLES.filter(([r]) => !v.roleNodes[r]).map(([r]) => r);
  const pictures = spec.hosted && caps().pictures;
  const header = scope ? `
    ${crumbsHtml([{ name: "Pages", attr: "data-pages-home" }, ...(tree?.ancestors ?? [])], "Where this page is")}
    <div class="page-head"><h2 class="page-title">${escapeHtml(plain(scope.name))}</h2>${kindTag(scope.kind, true)}${pageMenuHtml(scope, missingRoles, !!pictures)}</div>
    ${pictures ? `${pictureHtml(scope.id, scope.meta, escapeHtml, false)}<input type="file" accept="${PICTURE_MIMES.join(",")}" class="picture-input" data-picture-input="${escapeHtml(scope.id)}" hidden>` : ""}
    ${scopeMeta.tags?.length ? `<p class="meta">${scopeMeta.tags.map((t) => `<span class="chip quiet">${escapeHtml(t)}</span>`).join(" ")}</p>` : ""}
    ${scope.detail ? `<div class="detail page-detail">${renderMarkdown(scope.detail, scope.mentions)}</div>` : ""}
    ${workingNotesHtml(v.roleNodes, v.roleText)}` : `
    <h2>${v.isOutline ? "Pages" : "To-dos"}</h2>
    ${spec.tasksMode ? planBar(limits) : ""}`;
  // A page with nothing inside yet has nothing to switch between: the views come once it holds something.
  const emptyPage = !!scope && todoView === "tree" && !!tree && !withoutRoles(tree.children).length;
  const views = v.isOutline || emptyPage ? [] : ([...(scope ? [["tree", "Inside"]] : []), ["open", "Open"], ["plan", "Plan"], ["done", "Done"]] as [TodoView, string][]);
  return `
    ${header}
    ${views.length ? `<div class="task-controls"><div class="seg" role="group" aria-label="Show">${views
      .map(([vw, l]) => `<button type="button" class="seg-btn${vw === todoView ? " active" : ""}" data-todo-view="${vw}">${l}</button>`).join("")}</div>
      ${todoView === "tree" ? "" : `<p class="kinds who-chips">${v.whoChips.length > 2 ? v.whoChips.map(([w, l, n]) => `<button type="button" class="chip quiet${w === todoWho ? " active" : ""}" data-todo-who="${escapeHtml(w)}">${escapeHtml(l)} <span class="n">${n}</span></button>`).join(" ") : ""}</p>`}</div>` : ""}
    ${todoView === "done" && !v.isOutline ? '<p class="meta">Done to-dos are archived after 30 days of no changes, and stay searchable.</p>' : ""}
    ${addFormHtml(v)}
    ${bodyHtml(v, spec)}`;
}

// -- pieces ----------------------------------------------------------------------------

const ROLE_HELP: Record<ShownRole, string> = {
  rules: "How to work on this page: conventions, constraints, what to ask first",
  decisions: "What was decided and why, one dated line each",
  log: "Progress, how something was built, what is next",
};
const LOG_LINES = 5;

/** A page's working notes: its rules whole, its decisions and log by their latest lines. Adding one is in the page menu. */
function workingNotesHtml(nodes: Partial<Record<ShownRole, TreeNode>>, text: Map<string, EntityDetail>): string {
  const cards = SHOWN_ROLES.filter(([r]) => nodes[r]).map(([role, label]) => {
    const id = escapeHtml(nodes[role]!.id);
    const en = text.get(nodes[role]!.id);
    // Rules are short and stable, so they show whole; a log or a list of decisions shows its newest lines.
    const shown = role === "rules" ? { text: en?.detail ?? "", cut: false } : lastLines(en?.detail, LOG_LINES);
    // Closed, a card shows the newest line, so a glance at the page says where things stand.
    const peek = role === "rules" ? "" : plain(lastLines(en?.detail, 1).text);
    return `<details class="role-card" data-role="${role}" data-role-card="${id}">
      <summary><span class="role-name">${label}</span>${peek ? `<span class="role-peek">${escapeHtml(peek)}</span>` : ""}${shown.cut ? `<span class="hint">latest ${LOG_LINES}</span>` : ""}</summary>
      <div class="detail">${shown.text ? renderMarkdown(shown.text, en?.mentions ?? {}) : '<p class="meta">Empty.</p>'}</div>
      <p class="role-actions"><button type="button" class="link" data-entity="${id}">Open</button><button type="button" class="link" data-edit-entity="${id}">Edit</button></p></details>`;
  });
  return cards.length ? `<section class="working-notes" aria-label="Working notes">${cards.join("")}</section>` : "";
}

/**
 * Pages whose branch the reader folded, in the outline and a page's Inside view. Kept for the session, so a branch stays
 * folded when the page is drawn again (after ticking a to-do, a live update, coming back to the page).
 */
export const foldedPages = new Set<string>();

/** "5 open" as a quiet count, or nothing when nothing is open. */
const openCountHtml = (open: number): string => open ? `<span class="tree-count" title="${open} open to-do${open === 1 ? "" : "s"}, counting everything nested">${open}</span>` : "";

/** The fold button of a row with children, or a gap of the same width so titles line up. */
const foldHtml = (id: string, name: string, kids: number, folded = foldedPages.has(id)): string => kids
  ? `<button type="button" class="tree-toggle" data-tree-toggle="${escapeHtml(id)}" aria-expanded="${folded ? "false" : "true"}" data-name="${escapeHtml(plain(name))}" aria-label="${folded ? "Expand" : "Collapse"} ${escapeHtml(plain(name))}">${chevron}</button>`
  : `<span class="tree-toggle-gap"></span>`;

/** Collapse all / Expand all, when some page has something under it. */
const foldAllHtml = (ids: string[]): string => ids.length
  ? `<span class="tree-fold-all"><button type="button" class="link" data-tree-all="collapse" data-ids="${escapeHtml(ids.join(" "))}">Collapse all</button><button type="button" class="link" data-tree-all="expand" data-ids="${escapeHtml(ids.join(" "))}">Expand all</button></span>`
  : "";

/** The outline of all pages: nested under their parents (and folding), each with its open to-dos (everything below included). */
function pageListHtml(nodes: ProjectNode[]): string {
  const parents: string[] = [];
  const list = (ns: ProjectNode[], root: boolean): string => `<ul class="tree page-list${root ? " tree-root" : ""}">${ns.map((n) => {
    if (n.children.length) parents.push(n.id);
    return `<li class="tree-item page-row${foldedPages.has(n.id) && n.children.length ? " collapsed" : ""}" data-tree-id="${escapeHtml(n.id)}"><div class="tree-line is-page">${foldHtml(n.id, n.name, n.children.length)}
      <button type="button" class="note-title" data-entity="${escapeHtml(n.id)}">${escapeHtml(plain(n.name))}</button>${kindTag(n.kind)}${openCountHtml(n.open)}</div>
      ${n.snippet ? `<div class="tree-sub">${escapeHtml(plain(n.snippet))}</div>` : ""}
      ${n.children.length ? list(n.children, false) : ""}</li>`;
  }).join("")}</ul>`;
  const html = list(nodes, true);
  return parents.length ? `<p class="meta tree-meta">${foldAllHtml(parents)}</p>${html}` : html;
}

/** A page's Inside view: every page and to-do nested under it, at any depth, each page with a count of its open to-dos. */
function treeHtml(children: TreeNode[], today: string, treeShowDone: boolean): string {
  const isDone = (n: TreeNode) => n.kind === "todo" && n.status !== "open" && n.status !== "in_progress";
  const openIn = (n: TreeNode): number => n.children.reduce((sum, c) => sum + openIn(c), n.kind === "todo" && !isDone(n) ? 1 : 0);
  // A finished to-do hides unless asked for, but never while something open sits under it.
  const shows = (n: TreeNode): boolean => treeShowDone || !isDone(n) || n.children.some(shows);
  const finished = (ns: TreeNode[]): number => ns.reduce((sum, n) => sum + (isDone(n) ? 1 : 0) + finished(n.children), 0);
  const parents: string[] = [];
  const item = (n: TreeNode): string => {
    const kids = n.children.filter(shows);
    if (kids.length) parents.push(n.id);
    const done = isDone(n);
    const isTodo = n.kind === "todo";
    const who = n.assignee ? whoTag(n.assignee, escapeHtml) : "";
    const late = !done && !!n.due && n.due < today;
    const due = n.due && isTodo ? `<span class="due${late ? " overdue" : ""}">${late ? "overdue " : "due "}${escapeHtml(n.due)}</span>` : "";
    const lead = isTodo ? `<input type="checkbox" data-note-toggle="${escapeHtml(n.id)}" aria-label="Done"${done ? " checked" : ""}>` : "";
    const folded = kids.length && foldedPages.has(n.id);
    return `<li class="tree-item${done ? " done" : ""}${folded ? " collapsed" : ""}" data-tree-id="${escapeHtml(n.id)}"><div class="tree-line${isTodo ? "" : " is-page"}">${foldHtml(n.id, n.name, kids.length)}${lead}
      <button type="button" class="note-title" data-entity="${escapeHtml(n.id)}">${escapeHtml(plain(n.name))}</button>${isTodo ? "" : kindTag(n.kind)}${who}${due}
      ${isTodo ? (n.status === "in_progress" ? '<span class="tree-count is-taken">in progress</span>' : "") : openCountHtml(openIn(n))}</div>
      ${kids.length ? `<ul class="tree">${kids.map(item).join("")}</ul>` : ""}</li>`;
  };
  const shown = children.filter(shows);
  const hidden = finished(children);
  const body = shown.length ? `<ul class="tree tree-root">${shown.map(item).join("")}</ul>` : `<p class="meta empty-note">Nothing ${hidden ? "open " : ""}inside this page yet. Add a to-do or a page above.</p>`;
  const meta = [hidden ? `<button type="button" class="link" data-tree-done>${treeShowDone ? "Hide" : "Show"} ${hidden} finished</button>` : "", foldAllHtml(parents)].filter(Boolean).join("");
  return `${meta ? `<p class="meta tree-meta">${meta}</p>` : ""}${body}`;
}

/** What is nested in an entry, for its side panel: a compact, foldable outline (no checkboxes; a row opens its page). */
export function insideTreeHtml(nodes: TreeNode[]): string {
  const isDone = (n: TreeNode) => n.kind === "todo" && n.status !== "open" && n.status !== "in_progress";
  const openIn = (n: TreeNode): number => n.children.reduce((sum, c) => sum + openIn(c), n.kind === "todo" && !isDone(n) ? 1 : 0);
  const item = (n: TreeNode): string => {
    const isTodo = n.kind === "todo";
    const folded = n.children.length && foldedPages.has(n.id);
    const mark = isTodo ? `<span class="todo-dot${isDone(n) ? " done" : n.status === "in_progress" ? " taken" : ""}" aria-hidden="true"></span>` : "";
    return `<li class="tree-item${isDone(n) ? " done" : ""}${folded ? " collapsed" : ""}" data-tree-id="${escapeHtml(n.id)}"><div class="tree-line${isTodo ? "" : " is-page"}">${foldHtml(n.id, n.name, n.children.length)}${mark}
      <button type="button" class="note-title" data-entity="${escapeHtml(n.id)}">${isTodo ? `<span class="sr-only">${isDone(n) ? "done to-do" : "to-do"}: </span>` : ""}${escapeHtml(plain(n.name))}</button>${isTodo ? "" : kindTag(n.kind) + openCountHtml(openIn(n))}</div>
      ${n.children.length ? `<ul class="tree">${n.children.map(item).join("")}</ul>` : ""}</li>`;
  };
  return `<ul class="tree tree-root tree-compact">${nodes.map(item).join("")}</ul>`;
}

/**
 * The pages to unfold in the sidebar so `pageId` shows: every page above it, and the page itself when something is under it.
 * Empty when the page is not in the outline.
 */
export function sidePathTo(nodes: ProjectNode[], pageId: string): string[] {
  const find = (ns: ProjectNode[], trail: string[]): string[] | null => {
    for (const n of ns) {
      if (n.id === pageId) return n.children.length ? [...trail, n.id] : trail;
      const hit = find(n.children, [...trail, n.id]);
      if (hit) return hit;
    }
    return null;
  };
  return find(nodes, []) ?? [];
}

/**
 * The sidebar beside the Pages mode on wide screens: My to-dos, then every page as a foldable outline. `open` holds the pages
 * whose branch is unfolded, and only those: the caller unfolds the way to a page when it is opened (sidePathTo), so a branch
 * stays foldable even while the page in view sits inside it.
 */
export function sidebarHtml(nodes: ProjectNode[], o: { place: Place; pageId: string | null; open: Set<string>; todos: number }): string {
  const item = (n: ProjectNode): string => {
    const here = n.id === o.pageId;
    const unfolded = n.children.length > 0 && o.open.has(n.id);
    return `<li class="tree-item${n.children.length && !unfolded ? " collapsed" : ""}" data-side-id="${escapeHtml(n.id)}"><div class="side-line${here ? " here" : ""}">${n.children.length
      ? `<button type="button" class="tree-toggle" data-side-toggle="${escapeHtml(n.id)}" aria-expanded="${unfolded}" aria-label="${unfolded ? "Collapse" : "Expand"} ${escapeHtml(plain(n.name))}">${chevron}</button>`
      : `<span class="tree-toggle-gap"></span>`}<button type="button" class="side-link" data-entity="${escapeHtml(n.id)}"${here ? ' aria-current="page"' : ""} title="${escapeHtml(plain(n.name))}">${escapeHtml(plain(n.name))}</button>${n.open ? `<span class="side-count">${n.open}</span>` : ""}</div>
      ${unfolded ? `<ul class="tree">${n.children.map(item).join("")}</ul>` : ""}</li>`;
  };
  return `<div class="side-top">
      <button type="button" class="side-link side-place${o.place === "todos" ? " here" : ""}" data-place="todos"${o.place === "todos" ? ' aria-current="page"' : ""}><span class="side-icon" aria-hidden="true">✓</span>My to-dos${o.todos ? `<span class="side-count">${o.todos}</span>` : ""}</button>
      <button type="button" class="side-link side-place${o.place === "pages" && !o.pageId ? " here" : ""}" data-place="pages"${o.place === "pages" && !o.pageId ? ' aria-current="page"' : ""}><span class="side-icon" aria-hidden="true">▤</span>All pages</button>
    </div>
    <p class="side-head">Pages</p>
    ${nodes.length ? `<ul class="tree side-tree">${nodes.map(item).join("")}</ul>` : '<p class="meta side-empty">No pages yet.</p>'}`;
}

/** The hosted plan, writes left this month and any capped kinds, e.g. "Personal plan · 4,153 of 5,000 writes left", or a prompt to start the trial when there is no plan. */
function planBar(limits: Limits | null): string {
  if (!limits) return "";
  if (limits.plan === "none") {
    return `<p class="plan-bar is-low"><strong>No plan</strong> <span class="sep">·</span> <span class="plan-low">nothing can be added until you have one. What you saved earlier is kept.</span> <a href="/billing" data-open-settings="plan">See plans</a></p>`;
  }
  const parts: string[] = [`<strong>${escapeHtml(cap(limits.plan))} plan</strong>`];
  const reset = limits.writes_reset ? new Date(`${limits.writes_reset}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
  let low = false;
  if (limits.writes_left === null || limits.write_cap_month === null) parts.push("unlimited writes");
  else {
    low = limits.writes_left <= Math.max(5, limits.write_cap_month * 0.1);
    parts.push(`<span class="${low ? "plan-low" : ""}">${limits.writes_left.toLocaleString()} of ${limits.write_cap_month.toLocaleString()} writes left</span> <span class="hint">this month${reset ? `, resets ${escapeHtml(reset)}` : ""}</span>`);
  }
  for (const [k, n] of Object.entries(limits.kind_caps ?? {})) {
    const used = limits.kind_counts?.[k] ?? 0;
    const noun = n === 1 ? `${k} page` : `${k} pages`;
    parts.push(`<span class="${used >= n ? "plan-low" : ""}">${used} of ${n} ${escapeHtml(noun)}</span>`);
  }
  if (limits.state && limits.state !== "active") parts.push(`<span class="plan-low">${escapeHtml(limits.state.replace("_", " "))}</span>`);
  return `<p class="plan-bar${low ? " is-low" : ""}">${parts.join(' <span class="sep">·</span> ')}</p>`;
}
