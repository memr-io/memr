// The to-do, project and notes pages of Tasks mode, in three separable steps:
//   loadNotesData  fetch what the page needs (the only step that touches the network),
//   deriveNotes    work out what to show: grouping, ordering, counts (pure, no DOM),
//   renderNotes    turn that into HTML (pure, a string).
// Each can be tested on its own; main.ts only chooses when to run them and where to put the result.
import { escapeHtml, plain, renderMarkdown } from "./markdown.js";
import { SHOWN_ROLES, lastLines, nestProjects, pickRoles, withoutRoles, type ProjectNode, type ShownRole } from "./projects.js";
import { NOTE_GROUP, TASK_KINDS, type TodoView } from "./nav.js";
import { ApiError } from "./api.js";
import { pictureHtml } from "./picture.js";
import { caps } from "./host.js";
import { withTimeout } from "./net.js";
import type { Claim, EntityDetail, Limits, NoteRow, PageTree, TodoGraph, TreeNode } from "./api.js";

/** What a page needs to know about where it is. A subset of Nav plus the two facts about the build. */
export interface NotesSpec {
  kind: string;
  todoView: TodoView;
  todoWho: string;
  treeShowDone: boolean;
  projectId: string | null;
  /** Tasks mode (the tracker) rather than the node1 Notes panel. */
  tasksMode: boolean;
  /** The hosted app: projects have open counts and pages. */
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
  rows: NoteRow[];
  graph: TodoGraph | null;
  limits: Limits | null;
  /** Hosted, on the Projects list: the open to-dos, for each project's count. */
  openTodos: NoteRow[];
  /** The project page's project (null: none open, or `gone`). */
  scope: EntityDetail | null;
  /** The project was asked for but no longer exists (a 404; any other failure throws instead). */
  gone: boolean;
  tree: PageTree | null;
  roleText: Map<string, EntityDetail>;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** Which of the six assignee colors a name gets (the same name always the same one; no name is special). */
export const whoColor = (name: string): number => { let h = 0; for (const ch of name.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h % 6; };
export const whoTag = (name: string, esc: (s: string) => string): string => `<span class="who" data-who="${esc(name.toLowerCase())}" data-c="${whoColor(name)}">${esc(cap(name))}</span>`;

// -- 1. load ---------------------------------------------------------------------------

/** The last plan limits seen, so a slow plan lookup never holds the list back; the bar shows the last known state until it answers. */
let lastLimits: Limits | null = null;
let lastLimitsSig = "";
let SOFT_MS = 4000;
/** For tests: shorten the wait for best-effort parts. */
export const setSoftTimeouts = (ms: number) => { SOFT_MS = ms; };

/** An extra the page can do without: if it fails or is slow the page is drawn without it, never blocked on it. */
const soft = <T,>(p: Promise<T>, fallback: T, ms = SOFT_MS): Promise<T> => withTimeout(p, ms).catch(() => fallback);

/**
 * Fetch a page's data. The list itself (and a project's own record) must arrive, or this throws (the caller shows an error with
 * Retry); the rest (to-do chain, plan bar, project counts, tree, working notes) is best effort and bounded in time.
 * `onLateLimits` runs if the plan lookup answers after the page was drawn without it.
 */
export async function loadNotesData(api: NotesApi, spec: NotesSpec, onLateLimits?: () => void): Promise<NotesData> {
  const isTodo = spec.kind === "todo";
  const isProject = spec.kind === "project";
  const limitsP = api.limits().catch(() => lastLimits);
  let drawn = false; // the page has been handed back: a plan answer after this is late
  void limitsP.then((l) => {
    const sig = JSON.stringify(l);
    if (sig === lastLimitsSig) return;
    lastLimits = l;
    lastLimitsSig = sig;
    if (drawn) onLateLimits?.(); // the page went out without the plan bar (or with an old one): draw it once the answer is in
  });
  const scopeP: Promise<EntityDetail | "gone" | null> = spec.projectId
    ? api.entity(spec.projectId).catch((e) => { if (e instanceof ApiError && e.status === 404) return "gone" as const; throw e; })
    : Promise.resolve(null);
  const [rows, graph, limits, openTodos, scope, tree] = await Promise.all([
    api.notes(spec.kind, isTodo ? (spec.todoView === "done" ? "done,archived" : "open,in_progress,expired") : undefined),
    isTodo ? soft(api.todoGraph(), null as TodoGraph | null) : Promise.resolve(null),
    soft(limitsP, lastLimits, Math.min(1500, SOFT_MS)),
    isProject && spec.hosted ? soft(api.notes("todo", "open,in_progress"), [] as NoteRow[]) : Promise.resolve([] as NoteRow[]),
    scopeP,
    // The project page's place in the hierarchy: the pages above it (for the trail) and everything nested below it.
    spec.projectId ? soft(api.tree(spec.projectId), null as PageTree | null) : Promise.resolve(null as PageTree | null),
  ]);
  drawn = true;
  if (scope === "gone") return { rows, graph, limits, openTodos, scope: null, gone: true, tree: null, roleText: new Map() };
  // The project's working notes (rules, decisions, log) are notes inside it; their text goes on the page itself.
  const roleText = new Map<string, EntityDetail>();
  if (scope && tree) {
    await Promise.all(Object.values(pickRoles(tree.children)).map(async (n) => {
      try { roleText.set(n.id, await withTimeout(api.entity(n.id), SOFT_MS)); } catch { /* shown without its text */ }
    }));
  }
  return { rows, graph, limits, openTodos, scope, gone: false, tree, roleText };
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
  | { type: "projects"; nodes: ProjectNode[] }
  | { type: "list"; rows: NoteRow[] };

/** Everything the page shows, worked out: no HTML, no DOM. */
export interface NotesView {
  kind: string;
  label: string;
  isTodo: boolean;
  isProject: boolean;
  scope: EntityDetail | null;
  tree: PageTree | null;
  limits: Limits | null;
  today: string;
  /** The rows after the project filter (what a row lookup should know about). */
  rows: NoteRow[];
  expired: NoteRow[];
  body: NotesBody;
  /** Per row id: how many open to-dos wait on it, directly or further down the chain. */
  unlocks: Map<string, number>;
  /** Per project id: its open to-dos (the Projects list). */
  openCount: Map<string, number>;
  whos: string[];
  whoChips: [string, string, number][];
  addWho: string;
  roleNodes: Partial<Record<ShownRole, TreeNode>>;
  roleText: Map<string, EntityDetail>;
}

export function deriveNotes(data: NotesData, spec: NotesSpec, today: string, noteKinds: [string, string][]): NotesView {
  const { kind, todoView, todoWho } = spec;
  const isTodo = kind === "todo";
  const isProject = kind === "project";
  const { scope, tree, openTodos, limits } = data;
  const roleNodes = scope && tree ? pickRoles(tree.children) : {};
  const rows = scope ? data.rows.filter((r) => r.project?.id === scope.id) : data.rows;
  // Projects: how many open to-dos each one has.
  const openCount = new Map<string, number>();
  for (const t of openTodos) if (t.project) openCount.set(t.project.id, (openCount.get(t.project.id) ?? 0) + 1);
  const chain = data.graph ? analyseTodos(data.graph) : null;
  const label = noteKinds.find(([k]) => k === kind)?.[1] ?? kind;
  const whoOf = (r: NoteRow) => (r.assignee ?? "").toLowerCase();
  const stepOf = (r: NoteRow) => chain?.level.get(r.id) ?? 0;
  const unlocksOf = (r: NoteRow) => chain?.downstream(r.id).length ?? 0;
  const unlocks = new Map(rows.map((r) => [r.id, unlocksOf(r)]));
  const byDue = (a: NoteRow, b: NoteRow) => (a.due ?? "9999").localeCompare(b.due ?? "9999");
  const byName = (a: NoteRow, b: NoteRow) => a.name.localeCompare(b.name);
  const byWho = isTodo && todoWho ? rows.filter((r) => (todoWho === "none" ? !whoOf(r) : whoOf(r) === todoWho)) : rows;
  // Tasks of events that have passed need a decision, so they sit apart from the list that can be worked.
  const expired = isTodo && todoView !== "done" && todoView !== "tree" ? byWho.filter((r) => r.status === "expired") : [];
  const visible = expired.length ? byWho.filter((r) => r.status !== "expired") : byWho;
  let body: NotesBody;
  if (scope && isTodo && todoView === "tree") body = { type: "tree", nodes: withoutRoles(tree?.children ?? []) };
  else if (!visible.length && !expired.length) body = { type: "empty", text: isTodo && todoView === "done" ? "Nothing finished yet." : scope ? "No open to-dos in this project." : isProject ? "No projects yet. Add one, then pick it in a to-do's editor." : "Nothing here." };
  else if (isTodo && todoView === "plan") {
    // The chain as steps: everything in a step can be done at the same time once the step before it is finished.
    const steps = new Map<number, NoteRow[]>();
    for (const r of visible) steps.set(stepOf(r), [...(steps.get(stepOf(r)) ?? []), r]);
    body = { type: "plan", steps: [...steps.keys()].sort((a, b) => a - b).map((n) => ({ n, rows: steps.get(n)!.sort((a, b) => unlocksOf(b) - unlocksOf(a) || byDue(a, b) || byName(a, b)) })) };
  } else if (isTodo && todoView === "open") {
    // Ready work first (most unlocking first, then due date); waiting work follows in dependency order.
    body = {
      type: "open",
      // Taken work comes first: someone is on it, nobody else should start it.
      taken: visible.filter((r) => r.status === "in_progress").sort((a, b) => byName(a, b)),
      ready: visible.filter((r) => r.status !== "in_progress" && !r.blocked_by?.length).sort((a, b) => byDue(a, b) || unlocksOf(b) - unlocksOf(a) || byName(a, b)),
      waiting: visible.filter((r) => r.status !== "in_progress" && r.blocked_by?.length).sort((a, b) => stepOf(a) - stepOf(b) || byDue(a, b) || byName(a, b)),
    };
  } else if (isProject && spec.hosted) body = { type: "projects", nodes: nestProjects(visible.map((r) => ({ id: r.id, name: r.name, snippet: r.snippet, project: r.project })), openTodos.map((t) => t.project?.id)) };
  else body = { type: "list", rows: visible };
  const whoCount = (w: string) => rows.filter((r) => (w === "none" ? !whoOf(r) : whoOf(r) === w)).length;
  const whos = [...new Set(rows.map(whoOf).filter(Boolean))].filter((w) => whoCount(w) || w === todoWho);
  const whoChips = [["", "Everyone", rows.length], ...whos.map((w) => [w, cap(w), whoCount(w)]), ...(whoCount("none") ? [["none", "Unassigned", whoCount("none")]] : [])] as [string, string, number][];
  return {
    kind, label, isTodo, isProject, scope, tree, limits, today, rows, expired, body, unlocks, openCount, whos, whoChips,
    addWho: todoWho && todoWho !== "none" ? todoWho : "", roleNodes, roleText: data.roleText,
  };
}

// -- 3. render -------------------------------------------------------------------------


export interface RenderDeps {
  /** [kind, label] for every note kind (NOTE_KINDS of the client in use). */
  noteKinds: [string, string][];
}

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

const rowHtml = (r: NoteRow, v: NotesView, spec: NotesSpec): string => {
  const { isTodo, isProject, scope, today } = v;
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
  const project = r.project && !scope ? `<button type="button" class="note-project" data-${r.project.kind === "event" ? "event" : "entity"}="${escapeHtml(r.project.id)}">${escapeHtml(plain(r.project.name))}</button>` : "";
  const claim = r.status === "in_progress" && r.claimed ? claimHtml(r.claimed, r.id) : "";
  const decide = r.status === "expired"
    ? `<div class="note-wait decide"><span class="note-wait-label">Event passed</span>
          <button type="button" class="decide-btn" data-expired-act="done" data-id="${escapeHtml(r.id)}">Done</button>
          <button type="button" class="decide-btn" data-expired-act="archive" data-id="${escapeHtml(r.id)}">Archive</button>
          <button type="button" class="decide-btn danger" data-expired-act="delete" data-id="${escapeHtml(r.id)}">Delete</button></div>` : "";
  return `<li class="note-row${done ? " done" : ""}${blockers.length ? " is-blocked" : ""}">
      ${isTodo ? `<input type="checkbox" data-note-toggle="${escapeHtml(r.id)}" aria-label="Done"${done ? " checked" : ""}>` : ""}
      <div class="note-body">
        <div class="note-line"><button type="button" class="note-title" data-entity="${escapeHtml(r.id)}">${escapeHtml(plain(r.name))}</button>${project}${r.status === "expired" ? '<span class="expired-tag">expired</span>' : ""}${who}${due}${unlocks ? `<span class="unlocks" title="Waiting on this, directly or further down the chain">unlocks ${unlocks}</span>` : ""}</div>
        ${claim}
        ${decide}
        ${blockers.length ? `<div class="note-wait"><span class="note-wait-label">Waiting on</span>${shown}${more}</div>` : ""}
        ${isProject && spec.hosted ? `<div class="note-sub">${v.openCount.get(r.id) ? `${v.openCount.get(r.id)} open to-do${v.openCount.get(r.id) === 1 ? "" : "s"}` : "No open to-dos"}</div>` : ""}
        ${!isTodo && r.snippet ? `<div class="note-sub">${escapeHtml(plain(r.snippet))}</div>` : ""}
        ${tags ? `<div class="note-sub">${tags}</div>` : ""}
      </div></li>`;
};

const bodyHtml = (v: NotesView, spec: NotesSpec): string => {
  const list = (items: NoteRow[]) => `<ul class="rows notes">${items.map((r) => rowHtml(r, v, spec)).join("")}</ul>`;
  const b = v.body;
  const cleanup = v.expired.length ? `<h3 class="note-group">Needs a decision <span class="count">${v.expired.length}</span></h3>
    <p class="meta">These belong to events that have passed and were never finished. Nothing is deleted for you: mark each done, archive it, delete it, or open its event to move the date.</p>${list(v.expired)}` : "";
  let content: string;
  if (b.type === "tree") content = treeHtml(b.nodes, v.today, spec.treeShowDone);
  else if (b.type === "empty") content = `<p class="meta">${b.text}</p>`;
  else if (b.type === "plan") {
    content = `<p class="meta">Work through the steps in order. Everything within a step can happen at the same time.</p>
      ${b.steps.map(({ n, rows }) => `<h3 class="note-group">Step ${n + 1} <span class="hint">${n === 0 ? "can start now" : `after step ${n}`}</span></h3>${list(rows)}`).join("")}`;
  } else if (b.type === "open") {
    content = `${b.taken.length ? `<h3 class="note-group">In progress <span class="count">${b.taken.length}</span></h3>${list(b.taken)}` : ""}
      ${b.ready.length ? `<h3 class="note-group">Ready to start <span class="count">${b.ready.length}</span></h3>${list(b.ready)}` : ""}
      ${b.waiting.length ? `<h3 class="note-group">Waiting on others <span class="count">${b.waiting.length}</span></h3>${list(b.waiting)}` : ""}`;
  } else if (b.type === "projects") content = projectListHtml(b.nodes);
  else content = list(b.rows);
  return cleanup ? cleanup + content : content;
};

/** To-dos | Projects | Notes. Also shown with an error, so a wide screen (where this is its only way between the kinds) is never stuck on one. */
export function kindSwitchHtml(kind: string): string {
  return `<div class="seg task-kinds" role="group" aria-label="Show">${TASK_KINDS
    .map(([k, l]) => `<button type="button" class="seg-btn${k === (NOTE_GROUP.includes(kind) ? "note" : kind) ? " active" : ""}" data-notes-kind="${k}">${l}</button>`).join("")}</div>`;
}

/** The page's HTML. */
export function renderNotes(v: NotesView, spec: NotesSpec, deps: RenderDeps): string {
  const { kind, isTodo, isProject, scope, tree, limits } = v;
  const { todoView, todoWho, tasksMode } = spec;
  const scopeMeta = (scope?.meta ?? {}) as { tags?: string[] };
  const header = scope ? `
    <p class="project-back"><button type="button" class="link" data-project-back>Projects</button>${(tree?.ancestors ?? []).map((a) =>
      `<span class="crumb-sep">/</span><button type="button" class="link" data-entity="${escapeHtml(a.id)}">${escapeHtml(plain(a.name))}</button>`).join("")}<span class="crumb-sep">/</span><span class="crumb-here" aria-current="page">${escapeHtml(plain(scope.name))}</span></p>
    <h2>${escapeHtml(plain(scope.name))}</h2>
    <p class="buttons edit-bar"><button type="button" data-edit-entity="${escapeHtml(scope.id)}">Edit</button>
      <button type="button" class="secondary danger" data-delete-entity="${escapeHtml(scope.id)}">Delete</button></p>
    ${spec.hosted && caps().pictures ? pictureHtml(scope.id, scope.meta, escapeHtml) : ""}
    ${scopeMeta.tags?.length ? `<p class="meta">${scopeMeta.tags.map((t) => `<span class="chip quiet">${escapeHtml(t)}</span>`).join(" ")}</p>` : ""}
    ${scope.detail ? `<div class="detail project-detail">${renderMarkdown(scope.detail, scope.mentions)}</div>` : ""}
    ${workingNotesHtml(v.roleNodes, v.roleText)}
    <h3 class="project-todos">${todoView === "tree" ? "Everything in this project" : "To-dos"}</h3>` : `
    <h2>${tasksMode ? (isProject ? "Projects" : "Tasks") : "Notes"}</h2>
    ${planBar(limits, kind)}`;
  return `
    ${header}
    <div class="task-controls">
    ${tasksMode && !scope ? kindSwitchHtml(kind) : ""}
    ${isTodo ? `<div class="seg" role="group" aria-label="Show">${([...(scope ? [["tree", "Tree"]] : []), ["open", "Open"], ["plan", "Plan"], ["done", "Done"]] as [TodoView, string][])
      .map(([vw, l]) => `<button type="button" class="seg-btn${vw === todoView ? " active" : ""}" data-todo-view="${vw}">${l}</button>`).join("")}</div>` : ""}
    </div>
    ${tasksMode && !scope && NOTE_GROUP.includes(kind) ? `<p class="kinds note-kinds">${NOTE_GROUP.map((k) => [k, deps.noteKinds.find(([n]) => n === k)?.[1] ?? k]).filter(([k]) => kindsFor(deps.noteKinds, limits, kind).some(([n]) => n === k))
      .map(([k, l]) => `<button type="button" class="chip quiet${k === kind ? " active" : ""}" data-notes-kind="${k}">${escapeHtml(l)}</button>`).join(" ")}</p>` : ""}
    <p class="kinds kind-row">${kindsFor(deps.noteKinds, limits, kind).map(([k, l]) => `<button type="button" class="chip quiet${k === kind ? " active" : ""}" data-notes-kind="${k}">${escapeHtml(l)}</button>`).join(" ")}</p>
    ${isTodo ? `${todoView === "tree" ? "" : `<p class="kinds">${v.whoChips.map(([w, l, n]) => `<button type="button" class="chip quiet${w === todoWho ? " active" : ""}" data-todo-who="${escapeHtml(w)}">${escapeHtml(l)} <span class="n">${n}</span></button>`).join(" ")}</p>`}
    ${todoView === "done" ? '<p class="meta">Done to-dos are archived after 30 days of no changes, and stay searchable.</p>' : ""}` : ""}
    <form id="note-add" class="note-add">
      <input name="name" placeholder="${isTodo ? (scope ? `Add a to-do to ${escapeHtml(plain(scope.name))}` : "Add a to-do") : isProject ? "New project" : `New ${escapeHtml(v.label.toLowerCase().replace(/s$/, ""))}`}…" aria-label="Name" autocomplete="off" required>
      ${isTodo ? `<input name="assignee" list="add-assignees" value="${escapeHtml(v.addWho)}" placeholder="Unassigned" aria-label="Who does it" autocomplete="off" size="12"><datalist id="add-assignees">${v.whos.map((w) => `<option value="${escapeHtml(w)}">`).join("")}</datalist>
      <input type="date" name="due" aria-label="Due date">` : ""}
      <button type="submit" class="primary">Add</button>
    </form>
    ${bodyHtml(v, spec)}`;
}

// -- pieces ----------------------------------------------------------------------------

const ROLE_HELP: Record<ShownRole, string> = {
  rules: "How to work on this project: conventions, constraints, what to ask first",
  decisions: "What was decided and why, one dated line each",
  log: "Progress, how something was built, what is next",
};
const LOG_LINES = 5;

/** The project page's working notes: its rules whole, its decisions and log by their latest lines, and a way to add what is missing. */
function workingNotesHtml(nodes: Partial<Record<ShownRole, TreeNode>>, text: Map<string, EntityDetail>): string {
  const cards = SHOWN_ROLES.filter(([r]) => nodes[r]).map(([role, label]) => {
    const id = escapeHtml(nodes[role]!.id);
    const en = text.get(nodes[role]!.id);
    // Rules are short and stable, so they show whole; a log or a list of decisions shows its newest lines.
    const shown = role === "rules" ? { text: en?.detail ?? "", cut: false } : lastLines(en?.detail, LOG_LINES);
    // Closed, a card shows the newest line, so a glance at the page says where things stand.
    const peek = role === "rules" ? "" : plain(lastLines(en?.detail, 1).text);
    return `<details class="role-card" data-role="${role}"${role === "rules" ? " open" : ""}>
      <summary><span class="role-name">${label}</span>${peek ? `<span class="role-peek">${escapeHtml(peek)}</span>` : ""}${shown.cut ? `<span class="hint">latest ${LOG_LINES}</span>` : ""}</summary>
      <div class="detail">${shown.text ? renderMarkdown(shown.text, en?.mentions ?? {}) : '<p class="meta">Empty.</p>'}</div>
      <p class="role-actions"><button type="button" class="link" data-entity="${id}">Open</button><button type="button" class="link" data-edit-entity="${id}">Edit</button></p></details>`;
  });
  const missing = SHOWN_ROLES.filter(([r]) => !nodes[r]);
  const add = missing.length ? `<p class="role-add"><span class="hint">${cards.length ? "Add" : "Keep working notes here:"}</span>${missing.map(([r, l]) =>
    `<button type="button" class="chip quiet" data-add-role="${r}" title="${escapeHtml(ROLE_HELP[r])}">${l}</button>`).join(" ")}</p>` : "";
  return `<section class="working-notes" aria-label="Working notes">${cards.join("")}${add}</section>`;
}

/** The project list as a tree: sub-projects nest under their parent, and each count includes everything below it. */
function projectListHtml(nodes: ProjectNode[]): string {
  return `<ul class="rows notes project-list">${nodes.map((n) => `<li class="note-row project-row"><div class="note-body">
    <div class="note-line"><button type="button" class="note-title" data-entity="${escapeHtml(n.id)}">${escapeHtml(plain(n.name))}</button><span class="hint">${n.open ? `${n.open} open` : "nothing open"}</span></div>
    ${n.snippet ? `<div class="note-sub">${escapeHtml(plain(n.snippet))}</div>` : ""}
    ${n.children.length ? projectListHtml(n.children) : ""}</div></li>`).join("")}</ul>`;
}

/** A project's Tree view: every page and to-do nested under it, at any depth, each page with a count of its open to-dos. */
function treeHtml(children: TreeNode[], today: string, treeShowDone: boolean): string {
  const isDone = (n: TreeNode) => n.kind === "todo" && n.status !== "open" && n.status !== "in_progress";
  const openIn = (n: TreeNode): number => n.children.reduce((sum, c) => sum + openIn(c), n.kind === "todo" && !isDone(n) ? 1 : 0);
  // A finished to-do hides unless asked for, but never while something open sits under it.
  const shows = (n: TreeNode): boolean => treeShowDone || !isDone(n) || n.children.some(shows);
  const finished = (ns: TreeNode[]): number => ns.reduce((sum, n) => sum + (isDone(n) ? 1 : 0) + finished(n.children), 0);
  const item = (n: TreeNode): string => {
    const kids = n.children.filter(shows);
    const done = isDone(n);
    const who = n.assignee ? whoTag(n.assignee, escapeHtml) : "";
    const due = n.due && n.kind === "todo" ? `<span class="due${!done && n.due < today ? " overdue" : ""}">${!done && n.due < today ? "overdue " : "due "}${escapeHtml(n.due)}</span>` : "";
    const open = n.kind === "todo" ? 0 : openIn(n);
    const lead = n.kind === "todo"
      ? `<input type="checkbox" data-note-toggle="${escapeHtml(n.id)}" aria-label="Done"${done ? " checked" : ""}>`
      : `<span class="chip quiet tree-kind">${escapeHtml(n.kind)}</span>`;
    const toggle = kids.length
      ? `<button type="button" class="tree-toggle" data-tree-toggle aria-expanded="true" aria-label="Collapse ${escapeHtml(plain(n.name))}"></button>`
      : `<span class="tree-toggle-gap"></span>`;
    return `<li class="tree-item${done ? " done" : ""}"><div class="tree-line">${toggle}${lead}
      <button type="button" class="note-title" data-entity="${escapeHtml(n.id)}">${escapeHtml(plain(n.name))}</button>${who}${due}
      ${n.kind === "todo" ? "" : `<span class="hint">${open ? `${open} open` : "nothing open"}</span>`}</div>
      ${kids.length ? `<ul class="tree">${kids.map(item).join("")}</ul>` : ""}</li>`;
  };
  const shown = children.filter(shows);
  const hidden = finished(children);
  return `<p class="meta">Pages and to-dos nested under this project, at every level.
    ${hidden ? ` <button type="button" class="link" data-tree-done>${treeShowDone ? "Hide" : "Show"} ${hidden} finished</button>` : ""}</p>
    ${shown.length ? `<ul class="tree tree-root">${shown.map(item).join("")}</ul>` : `<p class="meta">Nothing ${hidden ? "open " : ""}under this project yet.</p>`}`;
}

/** The note kinds the plan allows (all of them on the node1 service), always keeping the one shown. */
/** The note kinds the plan allows (all of them on the node1 service), always keeping the one shown. */
function kindsFor(noteKinds: [string, string][], limits: Limits | null, shown: string) {
  const allowed = limits?.allowed_kinds;
  if (!allowed || allowed.includes("all")) return noteKinds;
  return noteKinds.filter(([k]) => allowed.includes(k) || k === shown);
}

/** The hosted plan, writes left this month and any capped kinds, e.g. "Personal plan · 4,153 of 5,000 writes left", or a prompt to start the trial when there is no plan. */
function planBar(limits: Limits | null, kind: string): string {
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
    parts.push(`<span class="${used >= n && k === kind ? "plan-low" : ""}">${used} of ${n} ${escapeHtml(noun)}</span>`);
  }
  if (limits.state && limits.state !== "active") parts.push(`<span class="plan-low">${escapeHtml(limits.state.replace("_", " "))}</span>`);
  return `<p class="plan-bar${low ? " is-low" : ""}">${parts.join(' <span class="sep">·</span> ')}</p>`;
}
