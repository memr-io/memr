// Navigation state: the one place that says which page the app is on. Pure data and functions, no DOM, so it can be tested.
//
// Everything that used to be spread over globals (notesKind, projectScope, tasksView, view, todoView, todoWho, treeShowDone,
// the tasksMode constant) and over DOM flags (body.tasks-mode, data-view, data-tasks-view, data-sheet) is one `Nav` value.
// A tab tap, a chip, a link, Back/Forward and a reload all produce a new Nav through `merge`; the app applies it to the page in
// one function (syncChrome in main.ts) and starts the load for it. Nothing else changes what is shown.

export type Mode = "tasks" | "timeline";
export type TodoView = "open" | "plan" | "done" | "tree";
export type Sheet = "filters" | "more" | null;
export type TabName = "tasks" | "projects" | "notes" | "feed" | "graph" | "changes" | "ask" | "filters" | "more";

export interface Nav {
  /** Tasks (the tracker, default) or Timeline (events as a feed and a graph). Switching is a view change, not a page load. */
  mode: Mode;
  /** Tasks mode only: the task pages, or the event list (the header's Tasks | Timeline switch on wide screens, and the node1 viewer). */
  section: "tasks" | "events";
  /** The note kind the task pages show: todo, project, or one of the Notes group. */
  kind: string;
  /** The project whose page is open (its write-up, working notes and to-dos), or null. */
  projectId: string | null;
  todoView: TodoView;
  /** "" everyone, "none" unassigned, else an assignee. */
  todoWho: string;
  /** A project page's Tree view: whether finished to-dos show. */
  treeShowDone: boolean;
  /** Timeline mode: the event list or the graph (the List | Graph switch; remembered, and a wide screen starts on the graph). */
  tlView: "feed" | "graph";
  /** The Filters or More sheet over a phone's tab bar. */
  sheet: Sheet;
}

/** The note kinds the Notes tab covers, in the order their chips show. */
export const NOTE_GROUP = ["note", "memory", "topic", "goal", "scratch"];
/** Tasks mode switches between these kinds; the rest of the Notes group sits under the Notes chip. */
export const TASK_KINDS: [string, string][] = [["todo", "To-dos"], ["project", "Projects"], ["note", "Notes"]];

export const initialNav = (): Nav => ({
  mode: "tasks", section: "tasks", kind: "todo", projectId: null, todoView: "open", todoWho: "", treeShowDone: false, tlView: "feed", sheet: null,
});

/** Which mode to start in: `?timeline=1|0` wins and is remembered; otherwise what was remembered; the default is Tasks. */
export function readMode(search: string, stored: string | null): { mode: Mode; remember: "0" | "1" | null } {
  const q = new URLSearchParams(search).get("timeline");
  if (q === "1" || q === "0") return { mode: q === "1" ? "timeline" : "tasks", remember: q };
  return { mode: stored === "1" ? "timeline" : "tasks", remember: null };
}

/** The kind a `?tab=` link asks for (the old Timeline-to-Tasks reload used it; bookmarks may still carry it). */
export const kindFromTab = (tab: string | null): string => (tab === "projects" ? "project" : tab === "notes" ? "note" : "todo");

/** Rules that keep a Nav consistent, whatever produced it. */
export function normalize(n: Nav): Nav {
  const out = { ...n };
  if (out.kind !== "todo") out.projectId = null; // a project's page is its to-dos, narrowed
  if (!out.projectId && out.todoView === "tree") out.todoView = "open"; // the Tree view belongs to a project page
  if (out.projectId && out.kind !== "todo") out.kind = "todo";
  return out;
}

export function merge(n: Nav, patch: Partial<Nav>): Nav { return normalize({ ...n, ...patch }); }

/** The bottom tab that matches the page shown: to-dos, projects (and a project's page) or the other notes. */
export function taskTab(n: Pick<Nav, "kind" | "projectId">): "tasks" | "projects" | "notes" {
  if (n.projectId || n.kind === "project") return "projects";
  return NOTE_GROUP.includes(n.kind) ? "notes" : "tasks";
}

/** Which tab is lit. A sheet being open lights its own tab. Graph is a view inside Timeline, so Timeline stays lit for both. */
export function activeTab(n: Nav): TabName {
  if (n.sheet) return n.sheet;
  if (n.mode === "timeline") return "feed";
  return n.section === "events" ? "feed" : taskTab(n);
}

/** What the tab bar does when tapped. `lastNoteKind` is the Notes kind last looked at (the Notes tab returns to it). */
export function tabPatch(tab: "tasks" | "projects" | "notes", lastNoteKind: string): Partial<Nav> {
  const kind = tab === "tasks" ? "todo" : tab === "projects" ? "project" : NOTE_GROUP.includes(lastNoteKind) ? lastNoteKind : "note";
  return { mode: "tasks", section: "tasks", kind, projectId: null, sheet: null };
}

/** The part of a Nav that decides which data the main view loads. Two Navs with the same key show the same thing. */
export function viewKey(n: Nav, wide: boolean): string {
  if (n.mode === "timeline") return `timeline|${n.tlView}`;
  if (n.section === "events") return "tasks-events";
  return `tasks|${n.kind}|${n.projectId ?? ""}|${n.todoView}|${n.todoWho}|${n.treeShowDone ? 1 : 0}`;
}

/** Which of the main view's loaders a Nav needs. */
export function mainView(n: Nav, wide: boolean): "notes" | "feed" | "graph" {
  if (n.mode === "tasks") return n.section === "events" ? "feed" : "notes";
  return n.tlView === "graph" ? "graph" : "feed";
}

// -- the address bar ---------------------------------------------------------------

export type PanelRef = { kind: "event" | "entity"; id: string } | null;

/** `#event=<id>` / `#entity=<id>`: the open panel, or else the open project page. Anything else is no hash. */
export function hashFor(n: Pick<Nav, "projectId">, panel: PanelRef): string {
  if (panel) return `${panel.kind}=${encodeURIComponent(panel.id)}`;
  if (n.projectId) return `entity=${encodeURIComponent(n.projectId)}`;
  return "";
}

export function parseHash(hash: string): { kind: "event" | "entity"; id: string } | null {
  const m = /^#(event|entity)=(.+)$/.exec(hash);
  if (!m) return null;
  try { return { kind: m[1] as "event" | "entity", id: decodeURIComponent(m[2]) }; } catch { return null; }
}
