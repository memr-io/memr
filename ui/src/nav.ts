// Navigation state: the one place that says which page the app is on. Pure data and functions, no DOM, so it can be tested.
//
// Everything that used to be spread over globals (notesKind, projectScope, tasksView, view, todoView, todoWho, treeShowDone,
// the tasksMode constant) and over DOM flags (body.tasks-mode, data-view, data-tasks-view, data-sheet) is one `Nav` value.
// A tab tap, a chip, a link, Back/Forward and a reload all produce a new Nav through `merge`; the app applies it to the page in
// one function (syncChrome in main.ts) and starts the load for it. Nothing else changes what is shown.

export type Mode = "tasks" | "timeline";
export type TodoView = "open" | "plan" | "done" | "tree";
export type Sheet = "filters" | "more" | null;
export type TabName = "todos" | "pages" | "feed" | "graph" | "changes" | "ask" | "filters" | "more";
/** The two places of the Pages mode: every to-do, wherever it sits; or the pages (all of them, or one open). */
export type Place = "todos" | "pages";

export interface Nav {
  /** Pages (the default: to-dos and pages) or Timeline (events as a feed and a graph). Switching is a view change, not a page load. */
  mode: Mode;
  /** Pages mode only: the pages, or the event list (the header's Pages | Timeline switch on wide screens, and the node1 viewer). */
  section: "tasks" | "events";
  /** My to-dos, or the pages. */
  place: Place;
  /** The page that is open (its write-up and everything nested in it), or null: the outline of all pages. Any page, of any kind. */
  pageId: string | null;
  /** My to-dos: open, plan or done. A page adds "tree": everything inside it, nested. */
  todoView: TodoView;
  /** "" everyone, "none" unassigned, else an assignee. */
  todoWho: string;
  /** A page's Inside view: whether finished to-dos show. */
  treeShowDone: boolean;
  /** Timeline mode: the event list or the graph (the List | Graph switch; remembered, and a wide screen starts on the graph). */
  tlView: "feed" | "graph";
  /** The Filters or More sheet over a phone's tab bar. */
  sheet: Sheet;
}

/** The kinds a page can be. A to-do is a page with a checkbox; these are the rest, in the order the add menu offers them. */
export const PAGE_KINDS = ["project", "note", "memory", "topic", "goal"] as const;
/** Whether a note kind opens as a page (to-dos, people, places and orgs open in the side panel). */
export const isPageKind = (kind: string): boolean => (PAGE_KINDS as readonly string[]).includes(kind) || kind === "scratch";

export const initialNav = (): Nav => ({
  mode: "tasks", section: "tasks", place: "todos", pageId: null, todoView: "open", todoWho: "", treeShowDone: false, tlView: "feed", sheet: null,
});

/** Which mode to start in: `?timeline=1|0` wins and is remembered; otherwise what was remembered; the default is Pages. */
export function readMode(search: string, stored: string | null): { mode: Mode; remember: "0" | "1" | null } {
  const q = new URLSearchParams(search).get("timeline");
  if (q === "1" || q === "0") return { mode: q === "1" ? "timeline" : "tasks", remember: q };
  return { mode: stored === "1" ? "timeline" : "tasks", remember: null };
}

/** The place a `?tab=` link asks for (old links say projects or notes: both are pages now). */
export const placeFromTab = (tab: string | null): Place => (tab === "projects" || tab === "notes" || tab === "pages" ? "pages" : "todos");

/** Rules that keep a Nav consistent, whatever produced it. */
export function normalize(n: Nav): Nav {
  const out = { ...n };
  if (out.pageId) out.place = "pages"; // an open page is one of the pages
  if (out.place === "pages" && !out.pageId) out.todoView = out.todoView === "tree" ? "open" : out.todoView; // the outline has no views
  if (!out.pageId && out.todoView === "tree") out.todoView = "open"; // Inside belongs to a page
  return out;
}

export function merge(n: Nav, patch: Partial<Nav>): Nav { return normalize({ ...n, ...patch }); }

/** The tab that matches the page shown. */
export const taskTab = (n: Pick<Nav, "place">): "todos" | "pages" => n.place;

/** Which tab is lit. A sheet being open lights its own tab. Graph is a view inside Timeline, so Timeline stays lit for both. */
export function activeTab(n: Nav): TabName {
  if (n.sheet) return n.sheet;
  if (n.mode === "timeline") return "feed";
  return n.section === "events" ? "feed" : taskTab(n);
}

/** What a To-dos or Pages tab does when tapped: to that place, at its top (the outline, for Pages). */
export function tabPatch(tab: Place): Partial<Nav> {
  return { mode: "tasks", section: "tasks", place: tab, pageId: null, sheet: null };
}

/** The part of a Nav that decides which data the main view loads. Two Navs with the same key show the same thing. */
export function viewKey(n: Nav, wide: boolean): string {
  if (n.mode === "timeline") return `timeline|${n.tlView}`;
  if (n.section === "events") return "tasks-events";
  if (n.place === "pages" && !n.pageId) return "tasks|pages";
  return `tasks|${n.place}|${n.pageId ?? ""}|${n.todoView}|${n.todoWho}|${n.treeShowDone ? 1 : 0}`;
}

/** Which of the main view's loaders a Nav needs. */
export function mainView(n: Nav, wide: boolean): "notes" | "feed" | "graph" {
  if (n.mode === "tasks") return n.section === "events" ? "feed" : "notes";
  return n.tlView === "graph" ? "graph" : "feed";
}

// -- the address bar ---------------------------------------------------------------

export type PanelRef = { kind: "event" | "entity"; id: string } | null;

/** `#event=<id>` / `#entity=<id>`: the open panel, or else the open page. Anything else is no hash. */
export function hashFor(n: Pick<Nav, "pageId">, panel: PanelRef): string {
  if (panel) return `${panel.kind}=${encodeURIComponent(panel.id)}`;
  if (n.pageId) return `entity=${encodeURIComponent(n.pageId)}`;
  return "";
}

export function parseHash(hash: string): { kind: "event" | "entity"; id: string } | null {
  const m = /^#(event|entity)=(.+)$/.exec(hash);
  if (!m) return null;
  try { return { kind: m[1] as "event" | "entity", id: decodeURIComponent(m[2]) }; } catch { return null; }
}
