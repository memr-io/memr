import "./style.css";

import { bounds } from "./dates.js";
import { api, ApiError, NOTE_KINDS, withStatus, type FindHit, type Backlink, type NoteRow, type TaskRow, type EntityDetail, type EntitySummary, type EventDetail, type EventSummary, type Manifest, type Change, type LiveState, type PageTree } from "./api.js";
import { caps, ext, type AppHandle } from "./host.js";
import { Feed, type FeedKind } from "./feed.js";
import { LifeGraph } from "./graph.js";
import { openEditor, openEntityEditor, resetEntityCache, setCanPrivate, type EditorContext } from "./editor.js";
import { initSettings } from "./settings.js";
import { watchForUpdate } from "./about.js";
import { laneLabel, laneOrder, setLanes } from "./lanes.js";
import { escapeHtml, plain, renderMarkdown } from "./markdown.js";
import { pictureHtml, preparePicture } from "./picture.js";
import { SHOWN_ROLES, withoutRoles, type ShownRole } from "./projects.js";
import { ago, analyseTodos, deriveNotes, foldedPages, insideTreeHtml, kindTag, loadNotesData, loadPages, outlineOf, renderNotes, ROW_PAGE, shownRows, sidebarHtml, sidePathTo, whoTag, type NotesSpec, type NotesView } from "./notes-view.js";
import { crumbsHtml } from "./crumbs.js";
import { keepFocus, wireKeyboard } from "./keyboard.js";
import { Loader, errorText, type LoadResult } from "./loader.js";
import { createLive } from "./live.js";
import { registerServiceWorker } from "./pwa.js";
import { TimeoutError, withTimeout } from "./net.js";
import { activeTab, hashFor, initialNav, isPageKind, placeFromTab, mainView, merge, parseHash, readMode, tabPatch, viewKey, type Nav, type PanelRef, type TodoView } from "./nav.js";

// How the app is put together (the full map of state and load paths is in viewer/STATE.md):
//  - `nav` (nav.ts) says which page this is. `go()` is the only thing that changes it, and `syncChrome()` is the only thing that
//    applies it to the page's classes and tab bar. A tab tap, a chip, a link, Back and a reload all go through `go()`.
//  - Every data load runs in a Loader slot (loader.ts): `view` for the main page, `panelLoad` for the side panel. Only the newest
//    load of a slot may draw; a failed or hung load becomes an error with Retry; a quiet refresh never shows loading or errors.
//  - Live updates (live.ts) are quiet refreshes, deferred while the person is navigating or typing.
//  - Nothing waits for anything it does not need: the first list loads at once, lanes/counts/plan load beside it.

// -- constants -----------------------------------------------------------------

const DAY = 86_400_000;
const YEAR = 365.25 * DAY;
/** The "Detail" menu: the least important event each choice shows. */
const DETAIL_MIN: Record<string, number> = { 1: 8, 2: 5, 3: 1 };
/** How long any one view's load may take before it is called failed (`?loadTimeout=ms` shortens it for tests). */
const LOAD_TIMEOUT_MS = Number(new URLSearchParams(location.search).get("loadTimeout")) || 20_000;

// -- state ---------------------------------------------------------------------

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const store = {
  get(key: string): string | null {
    try { return localStorage.getItem(key); } catch { return null; }
  },
  set(key: string, value: string) {
    try { localStorage.setItem(key, value); } catch { /* private mode: not remembered */ }
  },
};

const phoneQuery = window.matchMedia("(max-width: 760px)");
const wide = () => !phoneQuery.matches;

/** Where the app is. Changed only by go(). */
let nav: Nav = (() => {
  const params = new URLSearchParams(location.search);
  const start = readMode(location.search, store.get("lt.timeline"));
  if (start.remember) store.set("lt.timeline", start.remember);
  return merge(initialNav(), {
    mode: start.mode,
    place: placeFromTab(params.get("tab")), // ?tab= comes from links made before the modes switched in the page
    tlView: (store.get("lt.view") ?? (window.matchMedia("(max-width: 760px)").matches ? "feed" : "graph")) === "graph" ? "graph" : "feed",
    section: "tasks",
  });
})();

// Preferences, remembered in the browser.
let hiddenLanes = new Set<string>(JSON.parse(store.get("lt.hiddenLanes") ?? "[]"));
let hideSensitive = store.get("lt.hideSensitive") === "1";
let levelChoice = store.get("lt.level") ?? "auto";
/** Hosted timeline: events, people or organizations. */
let feedKind: FeedKind = "event";

// What is loaded and drawn.
let manifest: Manifest | null = null;
let loaded: EventSummary[] = [];
let current: EventDetail | null = null;
let currentEntity: EntityDetail | null = null;
/** What the side panel shows (for the Ask panel's context, the address and live redraws). */
let shown: PanelRef = null;
/** Which list is open in the panel (so a live update can redraw it). */
let openList: "notes" | "changes" | "gaps" | "details" | null = null;
let notesRows = new Map<string, NoteRow>();
let projectName = "";
/** Hosted: false while the group has no plan, which can hold nothing new. */
let canKeepLifeData = true;
/** What the main view is showing: its data, a loading placeholder, or an error. */
let mainState: "ok" | "loading" | "error" = "loading";

let timeline: LifeGraph | null = null; // built the first time the graph is shown
let feed!: Feed;

// Loads, one slot each: a newer load of the same slot replaces an older one.
const view = new Loader(() => LOAD_TIMEOUT_MS);
const panelLoad = new Loader(() => LOAD_TIMEOUT_MS);
const metaLoad = new Loader(() => LOAD_TIMEOUT_MS);

document.body.classList.add("ready"); // the tab bar is on screen from the start and answers every tap

// -- dates -----------------------------------------------------------------------

const today = () => new Date().toISOString().slice(0, 10);
const toDate = (iso: string) => new Date(`${iso}T00:00:00`);
const nextDay = (iso: string) => new Date(toDate(iso).getTime() + DAY);
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function describeDates(e: Pick<EventSummary, "start" | "end" | "ongoing"> & { spans?: EventSummary["spans"] }): string {
  if (e.spans && e.spans.length > 1) return e.spans.map((s, i, all) => `${s.start} → ${s.end ?? (i === all.length - 1 && e.ongoing ? "now" : "")}`.trim()).join(", ");
  if (!e.start) return e.end ? `until ${e.end} (start unknown)` : "no date yet";
  if (e.end) return `${e.start} → ${e.end}`;
  if (e.ongoing) return `${e.start} → now`;
  return e.start;
}

// -- navigation ------------------------------------------------------------------

/** Apply `nav` to the page: the one place that sets the mode, view and sheet flags and lights the tabs. */
function syncChrome() {
  const b = document.body;
  const tasks = nav.mode === "tasks";
  b.classList.toggle("tasks-mode", tasks);
  b.dataset.view = tasks ? "graph" : nav.tlView;
  b.dataset.tasksView = nav.section === "events" ? "list" : "tasks";
  b.classList.toggle("sheet-open", nav.sheet !== null);
  if (nav.sheet) b.dataset.sheet = nav.sheet; else delete b.dataset.sheet;
  const lit = activeTab(nav);
  document.querySelectorAll<HTMLElement>("[data-tab]").forEach((el) => el.classList.toggle("active", el.dataset.tab === lit));
  document.querySelectorAll<HTMLElement>("[data-switch-view]").forEach((el) => el.classList.toggle("active", el.dataset.switchView === ((switchesMode() ? nav.mode === "timeline" : nav.section === "events") ? "list" : "tasks")));
  document.querySelectorAll<HTMLElement>("[data-tl-view]").forEach((el) => el.classList.toggle("active", el.dataset.tlView === nav.tlView));
  b.classList.toggle("has-side", tasks && nav.section === "tasks");
  drawSidebar();
}

// -- the sidebar: My to-dos, All pages, and every page as an outline (wide screens, Pages mode) ----------------------

// A host page without the sidebar element simply has no sidebar.
const sideEl: HTMLElement = $("pages-nav") ?? document.createElement("nav");
let sideData: { pages: NoteRow[]; openTodos: NoteRow[] } | null = null;
let sideDrawn = "";
/**
 * The pages whose branch is unfolded in the sidebar (remembered in the browser). Opening a page unfolds the way to it once;
 * after that every branch folds freely, the one holding the page in view included.
 */
const sideOpen = new Set<string>(JSON.parse(store.get("lt.sideOpen") ?? "[]") as string[]);
/** The page whose way was last unfolded, so it is unfolded once per visit to the page and not on every redraw. */
let sideRevealed: string | null = null;
/** The first load of the sidebar while it is in flight, so redraws in the meantime do not start (and abort) another. */
let sideFirst: Promise<LoadResult> | null = null;
/** Set once the start has asked for the first page, so the sidebar never goes ahead of it. */
let sideStarted = false;

function drawSidebar() {
  if (!sideData) {
    // Shown but never loaded, e.g. after starting on the Timeline: load it now. The outline of all pages brings its own.
    if (sideStarted && document.body.classList.contains("has-side") && !sideFirst && !(nav.place === "pages" && !nav.pageId)) {
      sideFirst = loadSidebar().finally(() => { sideFirst = null; });
    }
    return;
  }
  const outline = outlineOf(sideData.pages, sideData.openTodos);
  if (nav.pageId && nav.pageId !== sideRevealed) {
    const way = sidePathTo(outline, nav.pageId);
    if (way.length || outline.length) sideRevealed = nav.pageId; // an outline without the page yet (just added) tries again next draw
    if (way.some((id) => !sideOpen.has(id))) { way.forEach((id) => sideOpen.add(id)); store.set("lt.sideOpen", JSON.stringify([...sideOpen])); }
  } else if (!nav.pageId) sideRevealed = null;
  const html = sidebarHtml(outline, { place: nav.place, pageId: nav.pageId, open: sideOpen, todos: sideData.openTodos.length });
  if (html === sideDrawn) return;
  const keep = sideEl.scrollTop, refocus = keepFocus(sideEl);
  sideEl.innerHTML = html;
  refocus();
  sideEl.scrollTop = keep;
  sideDrawn = html;
}

function setSidebar(pages: NoteRow[], openTodos: NoteRow[]) { sideData = { pages, openTodos }; drawSidebar(); }

/** Load the sidebar's pages. Best effort: the sidebar keeps what it had if this fails. */
const sideLoad = new Loader(() => LOAD_TIMEOUT_MS);
function loadSidebar(): Promise<LoadResult> {
  if (nav.mode !== "tasks") return Promise.resolve("skipped");
  return sideLoad.run(() => loadPages(api), { quiet: true, what: "the pages", loading: () => {}, ok: (d) => setSidebar(d.pages, d.openTodos), fail: () => {} });
}

function toggleSide(id: string) {
  const item = sideEl.querySelector(`[data-side-id="${CSS.escape(id)}"]`);
  const open = item?.classList.contains("collapsed") ?? !sideOpen.has(id);
  if (open) sideOpen.add(id); else sideOpen.delete(id);
  store.set("lt.sideOpen", JSON.stringify([...sideOpen]));
  drawSidebar();
  sideEl.querySelector<HTMLElement>(`[data-side-toggle="${CSS.escape(id)}"]`)?.focus();
}

// -- the sidebar's width: drag its edge, or focus the edge and use the arrow keys (remembered in the browser) ----------------

const SIDE_W = { min: 180, max: 520, start: 236, step: 16 };
const sideResizeEl = $("side-resize");
/** The width as drawn, kept between the sidebar's limits and never more than half the window. */
function setSideWidth(px: number, save: boolean) {
  const w = Math.round(Math.min(SIDE_W.max, Math.max(SIDE_W.min, Math.min(px, window.innerWidth / 2))));
  document.body.style.setProperty("--side-w", `${w}px`); // a custom property, so the CSP's style-src 'self' allows it
  sideResizeEl?.setAttribute("aria-valuenow", String(w));
  if (save) store.set("lt.sideW", String(w));
}
function wireSideResize() {
  const el = sideResizeEl;
  if (!el) return; // a host page without the handle keeps the fixed width
  el.setAttribute("aria-valuemin", String(SIDE_W.min));
  el.setAttribute("aria-valuemax", String(SIDE_W.max));
  const saved = Number(store.get("lt.sideW"));
  setSideWidth(saved > 0 ? saved : SIDE_W.start, false);
  const now = () => sideEl.getBoundingClientRect().width || SIDE_W.start;
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    const from = e.clientX - now();
    document.body.classList.add("side-resizing");
    const move = (m: PointerEvent) => setSideWidth(m.clientX - from, false);
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      document.body.classList.remove("side-resizing");
      setSideWidth(now(), true);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  });
  el.addEventListener("dblclick", () => setSideWidth(SIDE_W.start, true));
  el.addEventListener("keydown", (e) => {
    const by = e.key === "ArrowLeft" ? -SIDE_W.step : e.key === "ArrowRight" ? SIDE_W.step : 0;
    if (e.key === "Home") setSideWidth(SIDE_W.min, true);
    else if (e.key === "End") setSideWidth(SIDE_W.max, true);
    else if (by) setSideWidth(now() + by, true);
    else return;
    e.preventDefault();
  });
}

/** Keep the address in step with what is open: a panel's `#event=`/`#entity=`, else the open project. Opening is a step in history; closing replaces it. */
function syncHash(push: boolean) {
  const want = hashFor(nav, shown);
  if (location.hash.slice(1) === want) return;
  if (want && push) history.pushState(null, "", `#${want}`);
  else history.replaceState(null, "", want ? `#${want}` : location.pathname + location.search);
}

/** Remember the choices that outlive the page, and keep ?timeline= true to the mode shown. */
function persist(prev: Nav) {
  if (prev.mode !== nav.mode) {
    store.set("lt.timeline", nav.mode === "timeline" ? "1" : "0");
    history.replaceState(null, "", `${location.pathname}?timeline=${nav.mode === "timeline" ? 1 : 0}${location.hash}`);
  }
  if (prev.tlView !== nav.tlView) store.set("lt.view", nav.tlView);
}

/**
 * Go somewhere. Everything that changes the page (a tab, a chip, a link, Back, a mode switch) comes through here, synchronously:
 * the state changes and the page is updated at once, then the data loads in its own time. Nothing is queued and no tap is dropped.
 * `reload` loads the view even if it did not change (tapping the lit tab refreshes it).
 */
function go(patch: Partial<Nav>, o: { reload?: boolean; closePanel?: boolean; push?: boolean } = {}): Promise<LoadResult | void> {
  const prev = nav;
  nav = merge(nav, patch);
  const placeChanged = prev.mode !== nav.mode || prev.section !== nav.section || prev.place !== nav.place || prev.pageId !== nav.pageId;
  if (placeChanged && o.closePanel !== false) closePanel(false);
  persist(prev);
  syncChrome();
  syncHash(!!o.push);
  if (nav.mode === "timeline") ensureTimelineUi();
  const changed = viewKey(prev, wide()) !== viewKey(nav, wide());
  if (!changed && !o.reload) return Promise.resolve();
  // A view that is already on screen refreshes quietly; one that is new, or failed, shows its loading state or its error.
  return loadMain({ quiet: !changed && mainState === "ok" });
}

/** Change the Tasks page's kind or filter. In Timeline mode the same chips drive the Notes panel. */
function notesGo(patch: Partial<Nav>) {
  const r = go(patch, { closePanel: false });
  if (nav.mode === "timeline") void showNotesPanel();
  return r;
}

/** After a change was saved: show it, without a loading state. */
const reloadMain = () => loadMain({ quiet: mainState === "ok" });

function loadMain(o: { quiet: boolean }): Promise<LoadResult> {
  const v = mainView(nav, wide());
  return v === "notes" ? loadTasks(o) : v === "feed" ? loadFeed(o) : loadGraph(o);
}

// -- the main view: three kinds of page, one way to load each ---------------------

const loadingHtml = `<p class="meta boot-loading">Loading…</p>`;
/** A failed page: what went wrong and a Retry. A timeout already says what it was waiting for. */
const errorHtml = (what: string, e: Error) =>
  `<div class="load-error" role="alert"><p>${e instanceof TimeoutError ? "" : `Couldn't load ${escapeHtml(what)}: `}${escapeHtml(errorText(e))}</p><p><button type="button" class="primary" data-retry>Retry</button></p></div>`;

const tasksEl = $("tasks");
/** Working-note cards the reader opened, by the note's id: kept for the session, so they stay open when a page is drawn again. */
const openRoleCards = new Set<string>();
let tasksKey = "";
let tasksDrawn = "";
let tasksDeferred = false;
const tasksCache = new Map<string, string>(); // the last page drawn for each view: shown at once on a tap while the fresh one loads

const typingIn = (root: Element) => {
  const el = document.activeElement as HTMLElement | null;
  return !!el && root.contains(el) && el.matches("input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]), select, textarea");
};

/** Put a page into the Tasks area. Unchanged pages are not redrawn; a refresh keeps the scroll position and what was typed in the add form. */
function setTasksHtml(html: string, key: string, quiet: boolean) {
  const same = key === tasksKey;
  if (same && html === tasksDrawn) return;
  if (quiet && same && typingIn(tasksEl)) { tasksDeferred = true; return; } // never replace a form being filled in
  const keep = tasksEl.scrollTop;
  const typed = same ? tasksEl.querySelector<HTMLInputElement>("#note-add input[name=name]")?.value ?? "" : "";
  const refocus = same ? keepFocus(tasksEl) : null;
  tasksEl.innerHTML = `<div class="tasks-inner">${html}</div>`;
  for (const card of tasksEl.querySelectorAll<HTMLDetailsElement>("[data-role-card]")) card.open = openRoleCards.has(card.dataset.roleCard!);
  refocus?.();
  void showPictures(tasksEl);
  tasksKey = key;
  tasksDrawn = html;
  // What is on screen, for tests and styles: "todos", "pages" (the outline) or "page" (one page).
  const [, place = "", pageId = ""] = key.split("|");
  tasksEl.dataset.shown = pageId ? "page" : place;
  tasksEl.scrollTop = same ? keep : 0;
  const box = tasksEl.querySelector<HTMLInputElement>("#note-add input[name=name]");
  if (typed && box) box.value = typed;
}
function setTasksPlaceholder(html: string) { tasksEl.innerHTML = `<div class="tasks-inner">${html}</div>`; tasksKey = ""; tasksDrawn = ""; delete tasksEl.dataset.shown; }

function notesSpec(tasksMode = nav.mode === "tasks"): NotesSpec {
  return { place: nav.place, todoView: nav.todoView, todoWho: nav.todoWho, treeShowDone: nav.treeShowDone, pageId: nav.pageId, tasksMode, hosted: true };
}

/** The to-do, project and notes pages (Tasks mode). */
function loadTasks(o: { quiet: boolean }): Promise<LoadResult> {
  const spec = notesSpec();
  const key = viewKey(nav, wide());
  return view.run(() => loadNotesData(api, spec, () => void loadMain({ quiet: true })), {
    quiet: o.quiet, what: "the list",
    loading: () => {
      mainState = "loading";
      const cached = tasksCache.get(key);
      if (cached) setTasksHtml(cached, key, false); else setTasksPlaceholder(loadingHtml);
    },
    ok: (data) => {
      if (data.limits) applyLimits(data.limits);
      if (data.gone) { // the open page was removed elsewhere: back to the outline
        mainState = "ok";
        void go({ place: "pages", pageId: null });
        return;
      }
      if (data.scope && spec.pageId && data.scope.id !== spec.pageId) { // the open page was renamed: it has a new id
        mainState = "ok";
        void go({ pageId: data.scope.id });
        return;
      }
      const v = deriveNotes(data, spec, today());
      if (key !== shownFor) { shownRows.clear(); shownFor = key; } // another list: start again from the first rows
      lastNotes = { v, spec, key };
      notesRows = new Map(v.rows.map((r) => [r.id, r]));
      projectName = data.scope?.name ?? "";
      mainState = "ok";
      if (v.isOutline) setSidebar(data.rows, data.openTodos); // the outline just loaded every page: the sidebar can use it
      const html = renderNotes(v, spec);
      tasksCache.set(key, html);
      setTasksHtml(html, key, o.quiet);
    },
    fail: (e) => { mainState = "error"; setTasksPlaceholder(errorHtml(spec.pageId ? "the page" : spec.place === "pages" ? "the pages" : "the to-dos", e)); },
  });
}

// The list on screen, so "Show more" can draw more of it without asking the server again.
let lastNotes: { v: NotesView; spec: NotesSpec; key: string } | null = null;
let shownFor = "";

function showMoreRows(section: string) {
  if (!lastNotes) return;
  const { v, spec, key } = lastNotes;
  shownRows.set(section, (shownRows.get(section) ?? ROW_PAGE) + ROW_PAGE);
  const html = renderNotes(v, spec);
  tasksCache.set(key, html);
  setTasksHtml(html, key, true);
  // Keep the keyboard where it was: on the section's button while it has more to show.
  tasksEl.querySelector<HTMLElement>(`[data-show-more="${CSS.escape(section)}"]`)?.focus();
}

function applyLimits(limits: { allowed_kinds?: string[] }) {
  const allowed = limits.allowed_kinds;
  canKeepLifeData = !allowed || allowed.includes("all") || allowed.includes("event");
}

// Lanes decide what the event views ask for, so they wait briefly for them; but never long, and never in Tasks mode.
let lanesDone!: () => void;
const lanesReady = new Promise<void>((r) => { lanesDone = r; });
const lanesSoon = () => Promise.race([lanesReady, new Promise<void>((r) => setTimeout(r, 1500))]);
let laneSig = "";

function loadLanes(): Promise<LoadResult> {
  return metaLoad.run(() => api.lanes(), {
    quiet: true, what: "the lanes",
    ok: (defs) => {
      setLanes(defs);
      renderLanes();
      lanesDone();
      const sig = laneOrder().join(",");
      if (laneSig && sig !== laneSig && nav.mode === "timeline") void loadMain({ quiet: true });
      laneSig = sig;
    },
    fail: () => { lanesDone(); },
  });
}

const manifestLoad = new Loader(() => LOAD_TIMEOUT_MS);
function loadManifest(quiet = false): Promise<LoadResult> {
  return manifestLoad.run(() => api.manifest(), {
    quiet, what: "the event counts",
    ok: (m) => {
      manifest = m; updateCounts(); renderLanes();
      if (birthGuess && m.span.from) { birthGuess = false; birth = m.span.from; graph().setBirth(birth); fitLife(false); }
    },
    fail: (e) => statusError(`Couldn't load the event counts: ${errorText(e)}`),
  });
}

// -- the event feed -----------------------------------------------------------------

type FeedData =
  | { kind: "events"; min: number; result: EventSummary[]; upcoming: EventSummary[]; counts: Record<string, number> }
  | { kind: "entities"; list: EntitySummary[] };
let feedDrawn = false;
let feedSig = "";

/** The feed shows the whole life at one level of detail, newest first. */
function loadFeed(o: { quiet: boolean }): Promise<LoadResult> {
  const kind = feedKind;
  return view.run(async (): Promise<FeedData> => {
    await lanesSoon();
    if (kind !== "event") return { kind: "entities", list: (await api.entities()).filter((x) => x.kind === kind && !(hideSensitive && x.sensitive)) };
    // A list has no density problem like the graph, so Auto shows everything down to importance 3 (not the individual flights).
    const min = levelChoice === "auto" ? 3 : DETAIL_MIN[levelChoice] ?? 1;
    const lanes = laneOrder().filter((l) => !hiddenLanes.has(l));
    const from = "1900-01-01"; // a bound, not a start: the feed does not wait for the manifest to know the first date
    const [result, coming] = await Promise.all([
      api.range({ from, to: today(), min_importance: min, lanes }),
      // Planned events: everything dated after today, up to two years out.
      api.range({ from: iso(nextDay(today())), to: iso(new Date(Date.now() + 2 * 365 * 86400000)), min_importance: 1, lanes }),
    ]);
    const upcoming = visibleEvents(coming).filter((e) => e.start! > today());
    const counts = await withTimeout(api.taskCounts(upcoming.map((e) => e.id)), 4000).catch(() => ({}));
    return { kind: "events", min, result: visibleEvents(result), upcoming, counts };
  }, {
    quiet: o.quiet, what: "the events",
    loading: () => { mainState = "loading"; if (!feedDrawn) $("feed").innerHTML = loadingHtml; },
    ok: (d) => {
      mainState = "ok";
      const sig = JSON.stringify(d);
      if (feedDrawn && sig === feedSig) return; // nothing visible changed
      feedSig = sig;
      feedDrawn = true;
      if (d.kind === "entities") feed.setEntities(feedKind, d.list);
      else { feed.setEvents(d.result, d.min); feed.setUpcoming(d.upcoming, d.counts); }
      status("");
    },
    fail: (e) => { mainState = "error"; feedDrawn = false; feedSig = ""; $("feed").innerHTML = errorHtml("the events", e); },
  });
}

// -- the graph ----------------------------------------------------------------------

let birth: string | null = null;
/** The birth date is only the 1900 placeholder because the manifest had not arrived; its arrival refits the graph. */
let birthGuess = false;
/** The latest planned event in the next year, so the first view reaches it (null: none). */
let plannedUntil: Date | null = null;
let graphInit: Promise<void> | null = null;
let graphReady = false;
let lastQuery = "";
let pendingQuery = "";
let fetchTimer: ReturnType<typeof setTimeout> | undefined;
let graphSig = "";

function graph(): LifeGraph {
  return (timeline ??= new LifeGraph($("timeline"), {
    onSelect: (id) => void showEvent(id, false),
    onRangeChange: scheduleFetch,
    describeDates,
  }));
}

/** What Timeline mode needs that Tasks mode does not: the graph (built only now, once the page shows it), the counts, the plan. */
function ensureTimelineUi() {
  if (mainView(nav, wide()) === "graph") graph();
  if (!manifest) void loadManifest(true);
}

function syncItems() { timeline?.setEvents(visibleEvents(loaded)); }

/**
 * The least important event worth showing at a zoom: everything within about
 * three years, importance 5 and up across a whole life, sliding in between.
 */
function minImportanceForSpan(ms: number): number {
  if (levelChoice !== "auto") return DETAIL_MIN[levelChoice] ?? 1;
  const t = Math.log(Math.max(ms / YEAR, 3) / 3) / Math.log(40 / 3);
  return Math.round(1 + 4 * Math.min(1, t));
}

function scheduleFetch() {
  clearTimeout(fetchTimer);
  fetchTimer = setTimeout(() => { if (mainView(nav, wide()) === "graph") void loadGraph({ quiet: false, pan: true }); }, 120);
}

function windowQuery() {
  const w = graph().getWindow();
  const span = w.end.getTime() - w.start.getTime();
  const minImportance = minImportanceForSpan(span);
  // Load a margin either side so short pans don't need a round trip.
  const from = iso(new Date(w.start.getTime() - span / 2));
  const to = iso(new Date(w.end.getTime() + span / 2));
  const lanes = laneOrder().filter((l) => !hiddenLanes.has(l));
  return { from, to, minImportance, lanes, key: `${from}|${to}|${minImportance}|${lanes.join(",")}` };
}

/** The graph's one-time setup (birth date, planned events, zoom to fit). It costs requests, so it waits until the graph is shown. */
function ensureGraph(): Promise<void> {
  return (graphInit ??= (async () => { await findBirth(); fitLife(false); graphReady = true; })());
}

/** The graph's events for the window on screen. A pan or zoom comes here too (`pan`), and skips what it already has. */
function loadGraph(o: { quiet: boolean; pan?: boolean }): Promise<LoadResult> {
  const g = graph();
  if (o.pan) {
    const q = windowQuery();
    if (q.key === lastQuery || q.key === pendingQuery) return Promise.resolve("skipped");
  }
  return view.run(async () => {
    await lanesSoon();
    await ensureGraph();
    const q = windowQuery();
    pendingQuery = q.key;
    return { q, result: await api.range({ from: q.from, to: q.to, min_importance: q.minImportance, lanes: q.lanes }) };
  }, {
    quiet: o.quiet, what: "the timeline",
    loading: () => { mainState = "loading"; g.setLoading(true); },
    ok: ({ q, result }) => {
      mainState = "ok";
      pendingQuery = "";
      lastQuery = q.key;
      const sig = JSON.stringify(result);
      if (sig !== graphSig || !o.quiet) { graphSig = sig; loaded = result; syncItems(); }
      status(q.minImportance <= 1 ? "Showing everything" : `Showing importance ${q.minImportance} and up${levelChoice === "auto" ? " (zoom in for more)" : ""}`);
    },
    fail: (e) => {
      mainState = "error";
      // The window that failed counts as asked: moving the graph to the same place must not ask again by itself (that would be a retry
      // loop); Retry, a different window and a live refresh do ask. A set-up that never finished is started afresh on Retry.
      lastQuery = pendingQuery;
      pendingQuery = "";
      if (!graphReady) graphInit = null;
      g.setLoading(false);
      statusError(`Couldn't load events: ${errorText(e)}`);
    },
  });
}

/** Birth starts the trunk: the life lane's "Born" event, else the earliest date known. */
async function findBirth() {
  const from = manifest?.span.from ?? "1900-01-01";
  birthGuess = false;
  try {
    const life = await api.range({ from, to: today(), min_importance: 1, lanes: ["life"] });
    const born = life.find((e) => /^born\b/i.test(plain(e.title)))?.start;
    birth = born ?? manifest?.span.from ?? from; // the manifest may have arrived while the range loaded: use it, not the placeholder
    birthGuess = !born && !manifest?.span.from; // the manifest loads beside the graph and may not be here yet: refit when it comes (see loadManifest)
  } catch {
    birth = manifest?.span.from ?? null;
  }
  if (birth) graph().setBirth(birth);
  try {
    const ahead = await api.range({ from: iso(nextDay(today())), to: iso(new Date(Date.now() + 365 * 86400000)), min_importance: 1, lanes: [] });
    const starts = ahead.filter((e) => e.start && e.start > today()).map((e) => toDate(e.start!).getTime());
    plannedUntil = starts.length ? new Date(Math.max(...starts)) : null;
  } catch { plannedUntil = null; }
}

function fitLife(animate = true) {
  const from = toDate(birth ?? manifest?.span.from ?? iso(new Date(Date.now() - 40 * YEAR)));
  const to = plannedUntil && plannedUntil > new Date() ? plannedUntil : new Date();
  const pad = (to.getTime() - from.getTime()) * 0.04;
  graph().setWindow(new Date(from.getTime() - pad), new Date(to.getTime() + pad * 1.5), animate);
}

// -- timeline items ----------------------------------------------------------------

function visibleEvents<T extends EventSummary>(list: T[]): T[] {
  return list.filter((e) => !hiddenLanes.has(e.lane) && !(hideSensitive && e.sensitive));
}

// -- panel -----------------------------------------------------------------------

const panel = $("panel");
const body = $("panel-body");
let panelDrawn = "";
let panelRetry: (() => void) | null = null;

// The detail sits under the graph on wide screens; its handle drags the height (remembered).
{
  const main = panel.parentElement!;
  const grip = document.createElement("div");
  grip.className = "panel-grip";
  grip.setAttribute("role", "separator");
  grip.setAttribute("aria-orientation", "horizontal");
  grip.setAttribute("aria-label", "Resize the detail panel");
  panel.insertBefore(grip, body);
  const saved = Number(store.get("lt.panelH"));
  const setH = (h: number) => main.style.setProperty("--panel-h", `${Math.round(Math.min(Math.max(h, 160), main.clientHeight - 140))}px`);
  if (saved > 0) setH(saved);
  grip.addEventListener("pointerdown", (ev) => {
    grip.setPointerCapture(ev.pointerId);
    grip.classList.add("active");
    const move = (e: PointerEvent) => setH(main.getBoundingClientRect().bottom - e.clientY);
    const up = () => {
      grip.classList.remove("active");
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", up);
      store.set("lt.panelH", String(panel.offsetHeight));
      timeline?.redraw();
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
  });
}

/** Fill in the picture links of a drawn page (a link is signed, so it is fetched after the page is drawn; the picture shows once it loads). */
async function showPictures(root: HTMLElement) {
  for (const img of root.querySelectorAll<HTMLImageElement>("img[data-picture-path]")) {
    const url = await api.pictureUrl(img.dataset.picturePath!).catch(() => null);
    if (!url || !img.isConnected) continue;
    img.addEventListener("load", () => { img.hidden = false; }, { once: true });
    img.addEventListener("error", () => { img.closest("figure")?.remove(); }, { once: true });
    img.src = url;
  }
}

/** Upload (or replace) an entry's picture from a chosen file, then redraw the page it is on. */
async function changePicture(id: string, file: File | undefined, input?: HTMLInputElement) {
  if (!file) return;
  try {
    status("Saving the picture…");
    await api.setPicture(id, await preparePicture(file));
    status("Picture saved");
    await redrawEntry(id);
  } catch (e) {
    status(e instanceof ApiError ? e.problems.join("; ") : (e as Error).message, true);
  } finally { if (input) input.value = ""; }
}

async function dropPicture(id: string) {
  try {
    await api.removePicture(id);
    status("Picture removed");
    await redrawEntry(id);
  } catch (e) {
    status(e instanceof ApiError ? e.problems.join("; ") : (e as Error).message, true);
  }
}

/** Redraw the open page of an event or note (after its picture changed). */
const redrawEntry = (id: string) =>
  nav.pageId === id ? loadMain({ quiet: true }) : shown?.kind === "event" && shown.id === id ? showEvent(id, false) : showEntity(id, true);

/** Draw into the panel. A refresh (`keepScroll`) leaves the scroll position where it was. */
function setPanelHtml(html: string, o: { keepScroll?: boolean } = {}) {
  const keep = body.scrollTop;
  body.innerHTML = html;
  panelDrawn = html;
  panel.hidden = false;
  void showPictures(body);
  body.scrollTop = o.keepScroll ? keep : 0;
  document.body.classList.add("panel-open");
}

/** A page someone else built (the editor, a form): shown as it is, and any panel load still in flight is dropped. */
function openPanel(html: string) {
  panelLoad.cancel();
  shown = null;
  openList = null;
  setPanelHtml(html);
}

/** Close the panel. `syncUrl` false leaves the address to the caller (go() writes it once, after the state has changed). */
function closePanel(syncUrl = true) {
  panelLoad.cancel();
  shown = null;
  openList = null;
  current = null;
  panel.hidden = true;
  timeline?.setSelection(null);
  feed.setSelection(null);
  document.body.classList.remove("panel-open");
  if (syncUrl) syncHash(false);
}

/** Load something into the panel: shows "Loading…" at once, an error with Retry if it fails, and a refresh (`quiet`) leaves what is there. */
function loadPanel<T>(job: { what: string; quiet?: boolean; fetch: () => Promise<T>; draw: (data: T, quiet: boolean) => void }): Promise<LoadResult> {
  return panelLoad.run(job.fetch, {
    quiet: job.quiet, what: job.what,
    loading: () => { shown = null; openList = null; setPanelHtml(loadingHtml); },
    ok: (data) => job.draw(data, !!job.quiet),
    fail: (e, retry) => { panelRetry = retry; shown = null; openList = null; setPanelHtml(errorHtml(job.what, e)); },
  });
}

/** Draw a panel page unless a refresh found it unchanged. */
function drawPanelPage(html: string, quiet: boolean) {
  if (quiet && html === panelDrawn) return;
  setPanelHtml(html, { keepScroll: quiet });
}

/** Back to an address with nothing open: close what is open. */
function openFromHash() {
  const h = parseHash(location.hash);
  if (!h) {
    if (nav.pageId) { closePanel(); void go({ pageId: null }); }
    else if (shown) closePanel();
    return;
  }
  if (h.kind === "event") void showEvent(h.id); else void showEntity(h.id);
}

function chip(lane: string) {
  return `<span class="chip lane-${escapeHtml(lane)}">${escapeHtml(laneLabel(lane))}</span>`;
}

function eventRow(e: EventSummary, extra = "") {
  return `<li><button type="button" class="row" data-event="${escapeHtml(e.id)}">
    ${chip(e.lane)}<span class="row-title">${escapeHtml(plain(e.title))}</span>
    <span class="row-dates">${escapeHtml(describeDates(e))}</span>${extra}</button></li>`;
}

function showEvent(id: string, focus = true, quiet = false): Promise<LoadResult> {
  return loadPanel({
    what: "the event", quiet,
    fetch: () => api.event(id),
    draw(e, q) {
      current = e;
      timeline?.setSelection(id);
      feed.setSelection(id);
      shown = { kind: "event", id: e.id };
      openList = null;
      if (!q) {
        syncHash(true);
        if (focus && mainView(nav, wide()) === "graph") focusOn(e);
      }
      drawPanelPage(eventPanelHtml(e), q);
    },
  });
}

function eventPanelHtml(e: EventDetail): string {
  const precision = e.date_status === "needs_date"
    ? `<div class="notice">Dates are approximate.
         <button type="button" data-mark="${escapeHtml(e.id)}" data-to="good_enough">Good enough</button></div>`
    : e.date_status === "good_enough"
      ? `<div class="notice quiet">Approximate dates, marked good enough.
           <button type="button" data-mark="${escapeHtml(e.id)}" data-to="needs_date">Flag again</button></div>`
      : "";
  const flag = e.meta?.needs_detail as { question?: string } | undefined;
  const needsDetail = flag
    ? `<div class="notice">Needs more detail: ${escapeHtml(flag.question ?? "")}
         <button type="button" data-unflag="${escapeHtml(e.id)}">Detail is in</button></div>`
    : "";
  const links = e.links.length
    ? `<ul class="links">${e.links.map((l) => `<li><button type="button" class="link" data-entity="${escapeHtml(l.entity_id)}">
        <span class="role">${escapeHtml(l.role)}</span> ${escapeHtml(l.name)}</button></li>`).join("")}</ul>`
    : "";
  const children = e.children.length
    ? `<h3>Inside this</h3><ul class="rows">${e.children.map((c) => eventRow(c)).join("")}</ul>` : "";
  const tasks = eventTasksHtml(e);
  return `
    <p class="eyebrow">${chip(e.lane)} ${e.sensitive ? '<span class="chip quiet">sensitive</span>' : ""}${(e as { private?: boolean }).private ? ' <span class="chip quiet">private</span>' : ""}</p>
    <h2>${escapeHtml(plain(e.title))}</h2>
    <p class="dates">${escapeHtml(describeDates(e.spans ? e : e.effective ?? e))}</p>
    <p class="buttons edit-bar"><button type="button" data-edit="${escapeHtml(e.id)}">Edit</button>
      <button type="button" class="secondary" data-add-inside="${escapeHtml(e.id)}">Add inside this</button></p>
    ${caps().pictures ? pictureHtml(e.id, e.meta, escapeHtml) : ""}
    ${precision}${needsDetail}
    ${e.summary ? `<p class="summary">${renderMarkdown(e.summary, e.mentions)}</p>` : ""}
    ${e.detail ? `<div class="detail">${renderMarkdown(e.detail, e.mentions)}</div>` : ""}
    ${links}${children}${tasks}${backlinksHtml(e.backlinks)}
    <p class="meta">Confidence: ${escapeHtml(e.confidence)} · Source: ${escapeHtml(e.source)}</p>`;
}

/** An event's tasks: due with the event, and expired once it has passed. A multi-day event asks for the day. */
function eventTasksHtml(e: EventDetail): string {
  const tasks = e.tasks ?? [];
  const span = e.effective ?? e;
  const ranged = !!span.end && span.end !== span.start;
  const expired = tasks.filter((t) => t.status === "expired");
  const row = (t: TaskRow) => {
    const done = t.status === "done" || t.status === "archived";
    return `<li class="note-row${done ? " done" : ""}">
      <input type="checkbox" data-task-toggle="${escapeHtml(t.id)}" data-event-id="${escapeHtml(e.id)}" aria-label="Done"${done ? " checked" : ""}>
      <div class="note-body"><div class="note-line"><button type="button" class="note-title" data-entity="${escapeHtml(t.id)}">${escapeHtml(plain(t.name))}</button>
      ${t.status === "expired" ? '<span class="expired-tag" title="The event has passed and this was never finished">expired</span>' : ""}
      ${t.status === "in_progress" && t.claimed ? `<span class="claim-tag${t.claimed.stale ? " stale" : ""}">${escapeHtml(t.claimed.by || "someone")} · ${escapeHtml(ago(t.claimed.at))}</span>` : ""}
      ${t.assignee ? whoTag(t.assignee, escapeHtml) : ""}
      ${t.due ? `<span class="due">due ${escapeHtml(t.due)}</span>` : ""}</div></div></li>`;
  };
  return `<h3>Tasks${tasks.length ? ` <span class="count">${tasks.filter((t) => t.status === "open" || t.status === "in_progress" || t.status === "expired").length} open</span>` : ""}</h3>
    ${expired.length ? `<div class="notice">${expired.length === 1 ? "1 task was" : `${expired.length} tasks were`} never finished and this event has passed. Mark each done, or archive or delete it from Tasks.</div>` : ""}
    ${tasks.length ? `<ul class="rows notes">${tasks.map(row).join("")}</ul>` : '<p class="meta">No tasks yet.</p>'}
    <form class="note-add event-task-add" data-event-task-add="${escapeHtml(e.id)}">
      <input name="name" placeholder="Add a task…" aria-label="Task" autocomplete="off" required>
      <input type="date" name="due" aria-label="Due date"${ranged ? " required" : ""} title="${ranged ? `This event runs ${escapeHtml(describeDates(span))}: pick the day it is due` : "Due with the event unless you pick an earlier day"}">
      <button type="submit" class="primary">Add</button>
    </form>`;
}

async function addEventTask(eventId: string, form: FormData) {
  const name = String(form.get("name") ?? "").trim();
  if (!name) return;
  const due = String(form.get("due") ?? "");
  try {
    const { id } = await api.addEntity({ kind: "todo", name, meta: { status: "open", ...(due ? { due } : {}) } });
    await api.editEntity(id, { project: eventId } as never);
    status("Task added");
    await showEvent(eventId, false);
  } catch (err) {
    status(err instanceof ApiError ? err.problems.join("; ") : (err as Error).message, true);
  }
}

/** "Mentioned in": the events and notes that have a [[link]] to this one. */
function backlinksHtml(backlinks: Backlink[]): string {
  if (!backlinks?.length) return "";
  return `<h3>Mentioned in</h3><ul class="links">${backlinks.map((b) =>
    `<li><button type="button" class="link" data-${b.kind === "event" ? "event" : "entity"}="${escapeHtml(b.id)}"><span class="role">${escapeHtml(b.kind)}</span> ${escapeHtml(plain(b.title))}</button></li>`).join("")}</ul>`;
}

/** In the Pages mode a page (any note that is not a to-do) opens in the main view, on what is inside it. */
function openPage(id: string) {
  closePanel(false);
  return go({ place: "pages", pageId: id, todoView: "tree" }, { push: true });
}

function showEntity(id: string, quiet = false): Promise<LoadResult> {
  return loadPanel({
    what: "the page", quiet,
    fetch: async () => {
      try {
        const en = await api.entity(id);
        // Where a note sits (the pages above it) and what is nested in it: best effort, the panel shows without them.
        const isNote = !["person", "place", "org"].includes(en.kind);
        const [graph, tree] = await Promise.all([
          en.kind === "todo" ? withTimeout(api.todoGraph(), 4000).catch(() => null) : null,
          isNote ? withTimeout(api.tree(en.id), 4000).catch(() => null) : null,
        ]);
        return { en, chain: graph ? analyseTodos(graph) : null, tree };
      } catch (err) {
        if (quiet && err instanceof ApiError && err.status === 404) return null; // removed while it was open
        throw err;
      }
    },
    draw(m, q) {
      if (!m) { closePanel(); status("That entry was removed."); return; }
      const { en, chain, tree } = m;
      if (nav.mode === "tasks" && isPageKind(en.kind)) { void openPage(en.id); return; }
      currentEntity = en;
      shown = { kind: "entity", id: en.id };
      openList = null;
      if (!q) syncHash(true);
      drawPanelPage(entityPanelHtml(en, chain, tree), q);
    },
  });
}

/** Fold or unfold one branch of a hierarchy, and remember it so the branch stays that way when the page is drawn again. */
function setFolded(item: Element, fold: boolean) {
  const id = (item as HTMLElement).dataset.treeId;
  if (!item.querySelector(":scope > .tree")) return;
  item.classList.toggle("collapsed", fold);
  if (id) { if (fold) foldedPages.add(id); else foldedPages.delete(id); }
  const btn = item.querySelector(":scope > .tree-line > .tree-toggle");
  btn?.setAttribute("aria-expanded", String(!fold));
  if (btn instanceof HTMLElement) btn.setAttribute("aria-label", `${fold ? "Expand" : "Collapse"} ${btn.dataset.name ?? ""}`.trim());
}

function entityPanelHtml(en: EntityDetail, chain: ReturnType<typeof analyseTodos> | null, tree: PageTree | null = null): string {
  const events = visibleEvents(en.events);
  const isNote = !["person", "place", "org"].includes(en.kind);
  const meta = (en.meta ?? {}) as { tags?: string[]; status?: string; due?: string };
  const noteBar = !isNote ? "" : `${en.kind === "todo" ? `<button type="button" data-todo-toggle="${escapeHtml(en.id)}">${meta.status === "open" || !meta.status || meta.status === "in_progress" ? "Mark done" : "Reopen"}</button>${meta.status === "open" || !meta.status ? ` <button type="button" class="secondary" data-claim="${escapeHtml(en.id)}">Claim</button>` : ""}${meta.status === "in_progress" ? ` <button type="button" class="secondary" data-release="${escapeHtml(en.id)}" data-stale="${(en as { claimed?: { stale?: boolean } }).claimed?.stale ? "1" : ""}">Release</button>` : ""}` : ""}
    <button type="button" class="secondary danger" data-delete-entity="${escapeHtml(en.id)}">Delete</button>`;
  const todoRef = (b: { id: string; name: string; status: string }) =>
    `<li><button type="button" class="link${b.status === "open" || b.status === "in_progress" ? "" : " struck"}" data-entity="${escapeHtml(b.id)}">${escapeHtml(plain(b.name))}</button>${b.status === "open" || b.status === "in_progress" ? "" : ` <span class="hint">${escapeHtml(b.status)}</span>`}</li>`;
  const stepList = (ids: string[]) => `<ol class="chain">${ids.sort((a, b) => (chain!.level.get(a)! - chain!.level.get(b)!) || chain!.name(a).localeCompare(chain!.name(b)))
    .map((cid) => `<li><span class="step">step ${chain!.level.get(cid)! + 1}</span><button type="button" class="note-title" data-entity="${escapeHtml(cid)}">${escapeHtml(plain(chain!.name(cid)))}</button></li>`).join("")}</ol>`;
  const chainHtml = () => {
    const before = chain!.upstream(en.id);
    const after = chain!.downstream(en.id);
    return `<p class="meta">Step ${chain!.level.get(en.id)! + 1}: ${before.length ? `${before.length} to finish first` : "can start now"}${after.length ? `, ${after.length} waiting on it` : ""}.</p>
      ${before.length ? `<h3>Needs first, in order</h3>${stepList(before)}` : ""}
      ${after.length ? `<h3>Unlocks</h3>${stepList(after)}` : ""}`;
  };
  // The pages above this one, outermost first. Without the tree, a to-do still knows its own project (or event).
  const trail = tree?.ancestors.length ? tree.ancestors : en.project ? [{ id: en.project.id, name: en.project.name, kind: en.project.kind === "event" ? "event" : "project" }] : [];
  const inside = tree ? withoutRoles(tree.children) : [];
  const projectHtml = en.kind === "todo" && en.expired ? '<div class="notice">This event has passed and the task was never finished. Mark it done, or delete it, or move the event if it is still on.</div>'
    : en.kind === "project" && !inside.length ? `<h3>To-dos</h3>${en.todos?.length ? `<ul class="links">${en.todos.map(todoRef).join("")}</ul>` : `<p class="meta">None yet. Edit a to-do to add it to this project.</p>`}` : "";
  const insideHtml = inside.length ? `<h3>Inside this</h3>${insideTreeHtml(inside)}` : "";
  const todoLinks = en.kind !== "todo" ? "" : chain?.isOpen(en.id) ? chainHtml() : `${en.blockers?.length ? `<h3>Waiting on</h3><ul class="links">${en.blockers.map(todoRef).join("")}</ul>` : ""}
    ${en.blocks?.length ? `<h3>Blocking</h3><ul class="links">${en.blocks.map(todoRef).join("")}</ul>` : ""}`;
  const tagChips = (meta.tags ?? []).map((t) => `<span class="chip quiet">${escapeHtml(t)}</span>`).join(" ");
  const noteInfo = isNote
    ? `<p class="meta">${[en.kind === "todo" ? (meta.status === "archived" ? "Archived" : meta.status === "done" ? "Done" : meta.status === "in_progress" ? `In progress${(meta as { claimed_by?: string }).claimed_by ? ` with ${(meta as { claimed_by?: string }).claimed_by}` : ""}${(meta as { claimed_at?: string }).claimed_at ? ` for ${ago((meta as { claimed_at?: string }).claimed_at!)}` : ""}` : en.expired ? "Expired" : "Open") : "", (meta as { assignee?: string }).assignee ? `for ${cap((meta as { assignee?: string }).assignee!)}` : "", (en.due_effective ?? meta.due) ? `due ${en.due_effective ?? meta.due}` : ""].filter(Boolean).map(escapeHtml).join(" · ")} ${tagChips}</p>`
    : tagChips ? `<p class="meta">${tagChips}</p>` : "";
  return `
    ${crumbsHtml(trail.map((a) => ({ id: a.id, name: a.name, kind: a.kind })), "Where this is")}
    <p class="eyebrow"><span class="chip quiet">${escapeHtml(en.subkind ? `${en.kind} · ${en.subkind}` : en.kind)}</span>${(en as { private?: boolean }).private ? ' <span class="chip quiet">private</span>' : ""}</p>
    <h2>${escapeHtml(en.name)}</h2>
    <p class="buttons edit-bar"><button type="button" data-edit-entity="${escapeHtml(en.id)}">Edit</button> ${noteBar}</p>
    ${caps().pictures ? pictureHtml(en.id, en.meta, escapeHtml) : ""}
    ${noteInfo}
    ${projectHtml}
    ${todoLinks}
    ${en.detail ? `<div class="detail">${renderMarkdown(en.detail, en.mentions)}</div>` : ""}
    ${insideHtml}
    ${isNote ? "" : `<h3>On the timeline</h3>
    ${events.length ? `<ul class="rows">${events.map((e) => eventRow(e)).join("")}</ul>` : "<p class=\"meta\">Nothing yet.</p>"}`}
    ${backlinksHtml(en.backlinks)}
    <p class="meta">Confidence: ${escapeHtml(en.confidence)}${en.source ? ` · Source: ${escapeHtml(en.source)}` : ""}</p>`;
}

/** A list in the panel that a live update can redraw: Notes, Recent changes, Dates to find, Details to add. */
function showList<T>(kind: NonNullable<typeof openList>, what: string, fetch: () => Promise<T>, html: (data: T) => string, quiet = false) {
  return loadPanel({
    what, quiet, fetch,
    draw(data, q) {
      shown = null;
      openList = kind;
      if (!q) syncHash(false);
      drawPanelPage(html(data), q);
    },
  });
}

const showGaps = (quiet = false) => showList("gaps", "the dates to find", async () => visibleEvents(await api.gaps()), (gaps) => `
    <h2>Dates to find</h2>
    <p class="meta">These events are only known to the month or year. Filling them is optional; mark one good enough if that's all it needs.</p>
    <ul class="rows">${gaps.map((g) => eventRow(g, `<span class="row-hint">${escapeHtml(g.search_window)}</span>`)).join("")}</ul>`, quiet);

const showDetails = (quiet = false) => showList("details", "the details to add", async () => visibleEvents(await api.detailGaps()), (gaps) => `
    <h2>Details to add</h2>
    <p class="meta">These events are too thin to mean much yet. Each has the question that would fill it in.</p>
    <ul class="rows">${gaps.map((g) => eventRow(g, `<span class="row-hint">${escapeHtml(g.question)}</span>`)).join("")}</ul>`, quiet);

/** The outline of all pages in the side panel (Timeline mode, and the node1 viewer's Pages button). */
function showNotesPanel(quiet = false) {
  const spec: NotesSpec = { ...notesSpec(false), place: "pages", pageId: null };
  return showList("notes", "the pages", async () => ({ data: await loadNotesData(api, spec), spec }), ({ data, spec: s }) => {
    const v = deriveNotes(data, s, today());
    notesRows = new Map(v.rows.map((r) => [r.id, r]));
    return renderNotes(v, s);
  }, quiet);
}

// -- notes: to-dos, memories, projects ---------------------------------------------

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Create a project's rules, decisions or log note and open it for editing. */
async function addRole(role: ShownRole) {
  if (!nav.pageId || !projectName) return;
  const label = SHOWN_ROLES.find(([r]) => r === role)![1];
  try {
    const { id } = await api.addEntity({ kind: "note", name: `${plain(projectName)}: ${label.toLowerCase()}`, subkind: role, parent_id: nav.pageId });
    await reloadMain();
    status(`${label} added`);
    openEntityEditor(editorContext, await api.entity(id));
  } catch (e) {
    status(e instanceof ApiError ? e.problems.join("; ") : (e as Error).message, true);
  }
}

async function setTodoStatus(id: string, done: boolean, from: "list" | "entity") {
  try {
    const meta = notesRows.get(id)?.meta ?? ((currentEntity?.id === id ? currentEntity.meta : (await api.entity(id)).meta) as Record<string, unknown>);
    await api.editEntity(id, { meta: withStatus(meta, done ? "done" : "open") });
    status(done ? "Done" : "Reopened");
    if (from === "list") await reloadMain(); else await showEntity(id);
  } catch (err) {
    status(err instanceof ApiError ? err.problems.join("; ") : (err as Error).message, true);
  }
}

/** Hand an in-progress to-do back (status open). A live claim asks first: the assistant may well be working on it. */
async function releaseTodo(id: string, stale: boolean) {
  if (!stale && !confirm("An assistant took this recently and may still be working on it. Release it anyway?")) return;
  try {
    const meta = notesRows.get(id)?.meta ?? ((currentEntity?.id === id ? currentEntity.meta : (await api.entity(id)).meta) as Record<string, unknown>);
    await api.editEntity(id, { meta: withStatus(meta, "open") });
    status("Released");
    await reloadMain();
    if (currentEntity?.id === id) await showEntity(id);
  } catch (err) {
    status(err instanceof ApiError ? err.problems.join("; ") : (err as Error).message, true);
  }
}

/** The person takes a to-do for themselves, the same atomic claim an assistant makes: if an assistant got there first, say so. */
async function claimTodo(id: string) {
  try {
    const r = await api.claimTodo(id, "me");
    if (r.claimed) status("Claimed: it shows as in progress with you");
    else if (r.reason === "in_progress") status(`Already taken by ${r.held_by ?? "someone else"}`, true);
    else if (r.reason === "blocked") status("Blocked: finish what it waits on first", true);
    else status(`Not claimed: it is ${r.reason ?? "unavailable"}`, true);
    await reloadMain();
    if (currentEntity?.id === id) await showEntity(id);
  } catch (err) {
    status(err instanceof ApiError ? err.problems.join("; ") : (err as Error).message, true);
  }
}

/** An event's task ticked or unticked in the event panel. */
async function setEventTask(id: string, eventId: string, done: boolean) {
  try {
    const meta = (await api.entity(id)).meta as Record<string, unknown>;
    await api.editEntity(id, { meta: withStatus(meta, done ? "done" : "open") });
    status(done ? "Done" : "Reopened");
    await showEvent(eventId, false);
  } catch (err) {
    status(err instanceof ApiError ? err.problems.join("; ") : (err as Error).message, true);
  }
}

/** What to do with a task whose event has passed: the person decides, one at a time. */
async function decideExpired(id: string, act: "done" | "archive" | "delete") {
  if (act === "delete") { await deleteEntity(id); return; }
  try {
    const meta = notesRows.get(id)?.meta ?? ((await api.entity(id)).meta as Record<string, unknown>);
    await api.editEntity(id, { meta: withStatus(meta, act === "done" ? "done" : "archived") });
    status(act === "done" ? "Done" : "Archived");
    await reloadMain();
  } catch (err) {
    status(err instanceof ApiError ? err.problems.join("; ") : (err as Error).message, true);
  }
}

async function addNote(form: FormData) {
  const name = String(form.get("name") ?? "").trim();
  if (!name) return;
  // My to-dos adds a to-do; a page adds a to-do or a page inside itself; the outline adds a page at the top.
  const kind = nav.place === "todos" ? "todo" : String(form.get("kind") ?? "todo") || "todo";
  try {
    if (kind === "todo") {
      const due = String(form.get("due") ?? "");
      const assignee = String(form.get("assignee") ?? "").trim().toLowerCase();
      await api.addEntity({ kind: "todo", name, meta: { status: "open", ...(due ? { due } : {}), ...(assignee ? { assignee } : {}) }, ...(nav.pageId ? { parent_id: nav.pageId } : {}) });
      status("Added");
      await reloadMain();
    } else {
      const { id } = await api.addEntity({ kind, name, ...(nav.pageId ? { parent_id: nav.pageId } : {}) });
      status("Added");
      void loadSidebar();
      await openPage(id);
    }
  } catch (err) {
    status(err instanceof ApiError ? err.problems.join("; ") : (err as Error).message, true);
  }
}

async function deleteEntity(id: string) {
  if (!confirm(canUndo() ? "Delete this note? You can undo it from Recent changes." : "Delete this note?")) return;
  try {
    await api.removeEntity(id);
    status(canUndo() ? "Deleted. Undo it from Recent changes." : "Deleted");
    if (nav.pageId === id) await go({ pageId: null });
    else await reloadMain();
  } catch (err) {
    status(err instanceof ApiError ? err.problems.join("; ") : (err as Error).message, true);
  }
}

const ACTION: Record<string, string> = { create: "Added", update: "Edited", delete: "Removed", revert: "Undid a change to" };
const isEntityId = (id: string) => /^(person|place|org|memory|project|topic|goal|note|todo|scratch):/.test(id);

const showChanges = (quiet = false) => showList("changes", "recent changes", () => api.changes(40), (changes) => {
  const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const item = (c: Change) => `<li class="card${c.reverted ? " reverted" : ""}">
      <p class="meta">${escapeHtml(when(c.at))} · ${escapeHtml(c.actor.replace(/^agent:/, ""))}${c.reason ? ` · ${escapeHtml(c.reason)}` : ""}</p>
      <ul class="changes">${c.entries.map((e) => `<li>${ACTION[e.action] ?? e.action}
        <button type="button" class="link" data-${isEntityId(e.id) ? "entity" : "event"}="${escapeHtml(e.id)}">${escapeHtml(plain(e.title ?? e.id))}</button></li>`).join("")}</ul>
      ${c.reverted ? '<p class="ask-state">Undone</p>'
        : `<p class="buttons"><button type="button" class="secondary" data-undo="${c.change}">Undo</button></p>`}</li>`;
  return `
    <h2>Recent changes</h2>
    <p class="meta">${canUndo() ? "Everything changes at once, and any change can be undone. If something was edited again since, undo that later change first." : "Every change, newest first."}</p>
    ${changes.length ? `<ul class="cards">${changes.map(item).join("")}</ul>` : '<p class="meta">Nothing yet.</p>'}`;
}, quiet);

// -- search: by meaning and keywords, with suggestions while typing --------------------

const hitKind = (h: FindHit) => (h.kind === "event" ? "event" : "entity");
const visibleHits = (hits: FindHit[]) => hits.filter((h) => !(hideSensitive && h.sensitive) && !(h.lane && hiddenLanes.has(h.lane)));
const hitMeta = (h: FindHit) => h.kind === "event"
  ? [describeDates(h), h.lane ? (laneLabel(h.lane)) : ""].filter(Boolean).join(" · ")
  : h.kind;

function hitRow(h: FindHit) {
  return `<li><button type="button" class="row" data-${hitKind(h)}="${escapeHtml(h.id)}">
    ${h.kind === "event" ? chip(h.lane ?? "other") : `<span class="chip quiet">${escapeHtml(h.kind)}</span>`}<span class="row-title">${escapeHtml(plain(h.title))}</span>
    <span class="row-dates">${escapeHtml(hitMeta(h))}</span></button></li>`;
}

function showSearch(q: string) {
  return loadPanel({
    what: "the results",
    fetch: async () => visibleHits(await api.find(q, 50)),
    draw(hits) {
      shown = null;
      openList = null;
      syncHash(false);
      setPanelHtml(`
    <h2>Results for “${escapeHtml(q)}”</h2>
    <p class="meta">Best matches first, by meaning and keywords.</p>
    ${hits.length ? `<ul class="rows">${hits.map(hitRow).join("")}</ul>` : '<p class="meta">Nothing matched.</p>'}`);
    },
  });
}

/** A list of candidates under the search box that updates as you type. */
function wireSearch() {
  const form = $("search");
  const input = $<HTMLInputElement>("q");
  const box = document.createElement("ul");
  box.id = "search-suggest";
  box.className = "suggest";
  box.setAttribute("role", "listbox");
  box.hidden = true;
  form.append(box);
  let timer: number | undefined;
  let controller: AbortController | null = null;
  let hits: FindHit[] = [];
  let active = -1;

  const close = () => { box.hidden = true; active = -1; input.removeAttribute("aria-activedescendant"); };
  const open = (h: FindHit) => {
    close();
    if (h.kind === "event") void showEvent(h.id); else void showEntity(h.id);
  };
  const fullResults = () => {
    const q = input.value.trim();
    close();
    if (q.length >= 2) void showSearch(q);
  };
  const render = () => {
    if (!hits.length) {
      box.innerHTML = '<li class="s-empty">Nothing matched yet</li>';
    } else {
      box.innerHTML = hits.map((h, i) => `<li role="option" id="sg-${i}" data-i="${i}" class="${i === active ? "active" : ""}" aria-selected="${i === active}">
          <span class="s-title">${h.kind === "event" ? "" : `<span class="chip quiet">${escapeHtml(h.kind)}</span> `}${escapeHtml(plain(h.title))}</span>
          <span class="s-meta">${escapeHtml(hitMeta(h))}${h.summary && h.kind === "event" ? ` · ${escapeHtml(plain(h.summary).slice(0, 80))}` : ""}</span></li>`).join("")
        + `<li class="s-all" data-all="1">See all results</li>`;
    }
    box.hidden = false;
    if (active >= 0) input.setAttribute("aria-activedescendant", `sg-${active}`); else input.removeAttribute("aria-activedescendant");
  };
  const suggest = async () => {
    const q = input.value.trim();
    if (q.length < 2) { controller?.abort(); close(); return; }
    controller?.abort();
    controller = new AbortController();
    try {
      hits = visibleHits(await api.find(q, 8, controller.signal));
      active = -1;
      render();
    } catch (err) {
      if ((err as Error).name !== "AbortError") close(); // a newer keystroke replaced this one, or the search failed
    }
  };

  input.addEventListener("input", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void suggest(), 180);
  });
  input.addEventListener("focus", () => { if (hits.length && input.value.trim().length >= 2) box.hidden = false; });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") { if (!box.hidden) { ev.stopPropagation(); close(); } return; }
    if (box.hidden || !hits.length) return;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      const n = hits.length;
      active = ev.key === "ArrowDown" ? (active + 1) % n : (active - 1 + n) % n;
      render();
    } else if (ev.key === "Enter" && active >= 0) {
      ev.preventDefault();
      open(hits[active]);
    }
  });
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (active >= 0 && hits[active]) open(hits[active]); else fullResults();
  });
  box.addEventListener("mousedown", (ev) => ev.preventDefault()); // keep focus in the input
  box.addEventListener("click", (ev) => {
    const li = (ev.target as HTMLElement).closest("li");
    if (!li) return;
    if (li.dataset.all) fullResults();
    else if (li.dataset.i) open(hits[Number(li.dataset.i)]);
  });
  document.addEventListener("click", (ev) => { if (!form.contains(ev.target as Node)) close(); });
}

/** Bring an event into view, zooming so its level of detail is shown. */
function focusOn(e: Pick<EventSummary, "id" | "start" | "end" | "ongoing" | "level">) {
  if (!e.start) return;
  const start = toDate(bounds(e.start)[0]).getTime();
  const end = e.end ? nextDay(bounds(e.end)[1]).getTime() : e.ongoing ? Date.now() : nextDay(bounds(e.start)[1]).getTime();
  const maxSpan = e.level === 3 ? 3.5 * YEAR : e.level === 2 ? 50 * YEAR : 120 * YEAR;
  const span = Math.min(Math.max((end - start) * 1.6, 120 * DAY), maxSpan);
  const mid = (start + end) / 2;
  graph().setWindow(new Date(mid - span / 2), new Date(mid + span / 2), true);
}

// -- editing ---------------------------------------------------------------------

// -- editing ---------------------------------------------------------------------

const editorContext: EditorContext = {
  openPanel,
  status,
  async saved(id, message) {
    status(message);
    await refresh();
    await showEvent(id);
  },
  cancel(id) {
    if (id) void showEvent(id, false);
    else closePanel();
  },
  async savedEntity(id, message) {
    status(message);
    await refresh();
    await showEntity(id);
  },
  cancelEntity(id) {
    void showEntity(id);
  },
  async removed(message) {
    status(message);
    closePanel();
    await refresh();
  },
};

async function editEvent(id: string) {
  try {
    const e = current?.id === id ? current : await api.event(id);
    await openEditor(editorContext, e);
  } catch (err) {
    status((err as Error).message, true);
  }
}

/** Hosted timeline: add a person or organization by name, then open it to fill in the rest. */
async function addFeedEntity(kind: FeedKind, name: string) {
  try {
    const { id } = await api.addEntity({ kind, name });
    resetEntityCache();
    status("Added");
    await openEntityEditor(editorContext, await api.entity(id));
    if (mainView(nav, wide()) === "feed") await loadFeed({ quiet: true });
  } catch (err) {
    status(err instanceof ApiError ? err.problems.join("; ") : (err as Error).message, true);
  }
}

async function addEvent(parentId?: string) {
  let defaults = {};
  if (parentId) {
    const p = current?.id === parentId ? current : await api.event(parentId);
    defaults = { parent_id: p.id, lane: p.lane, importance: Math.max(1, p.importance - 2), start: p.start ?? undefined };
  }
  await openEditor(editorContext, null, defaults);
}

// -- controls --------------------------------------------------------------------

function status(text: string, error = false) {
  const el = $("status");
  el.textContent = text;
  el.classList.toggle("error", error);
}

/** An error in the status line, with a Retry that reloads what the page is showing. */
function statusError(text: string) {
  status(text, true);
  const b = document.createElement("button");
  b.type = "button";
  b.className = "link";
  b.dataset.retry = "main";
  b.textContent = "Retry";
  $("status").append(" ", b);
}

function renderLanes() {
  const present = manifest ? new Set(manifest.lanes.map((l) => l.lane)) : null;
  const lanes = laneOrder().filter((l) => !present || present.has(l));
  $("lanes").innerHTML = lanes.map((l) => `<label class="lane-toggle lane-${l}">
      <input type="checkbox" value="${l}" ${hiddenLanes.has(l) ? "" : "checked"}> ${escapeHtml(laneLabel(l))}</label>`).join("");
}

function updateCounts() {
  if (!manifest) return;
  $("gap-count").textContent = String(manifest.counts.needs_date);
  $("detail-count").textContent = String(manifest.counts.needs_detail ?? 0);
}

/** After a save: show what changed, quietly. */
async function refresh() {
  if (nav.mode === "timeline" || nav.section === "events") void loadManifest(true);
  await reloadMain();
}

// -- live updates ----------------------------------------------------------------
// The server announces every change, whoever made it (another editor, an agent, a job), and the page refreshes what is on screen,
// quietly: no loading state, no scroll or panel reset, nothing redrawn if nothing visible changed. A refresh waits while a page the
// person asked for is loading, and while a form is being filled in; it is deferred then, not dropped.

/** True while a text box or editor in the panel has the focus (typing in progress). */
function typingInPanel(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el || !body.contains(el)) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  return el instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit"].includes(el.type);
}

const live = createLive({
  run: refreshQuietly,
  canRun: () => !view.busy && !panelLoad.busy && !document.getElementById("editor") && !typingInPanel(),
});
view.onIdle(() => live.settled());
panelLoad.onIdle(() => live.settled());

async function refreshQuietly() {
  resetEntityCache();
  ext().invalidate?.();
  const results = await Promise.all([
    loadMain({ quiet: true }),
    loadSidebar(),
    nav.mode === "timeline" || nav.section === "events" ? loadManifest(true) : Promise.resolve("ok" as LoadResult),
    refreshPanelQuietly(),
  ]);
  if (results.includes("failed")) throw new Error("refresh failed"); // stays pending: the next trigger or the retry timer runs it again
}

function refreshPanelQuietly(): Promise<LoadResult> {
  if (panel.hidden || document.getElementById("editor") || typingInPanel()) return Promise.resolve("skipped");
  if (shown) return shown.kind === "event" ? showEvent(shown.id, false, true) : showEntity(shown.id, true);
  if (openList === "notes") return showNotesPanel(true);
  if (openList === "changes") return showChanges(true);
  if (openList === "gaps") return showGaps(true);
  if (openList === "details") return showDetails(true);
  return Promise.resolve("skipped");
}

let liveDown = false;
function startLiveUpdates() {
  const watch = ext().watch;
  if (watch) {
    // The host's own source (the hosted app: Supabase Realtime, where row security decides which changes reach this person).
    // If its channel is not joined, a timer stands in.
    watch(() => live.notify(), (s: LiveState) => { liveDown = s === "down"; });
  } else {
    const stream = new EventSource("/api/stream"); // reconnects by itself
    let opened = false;
    stream.addEventListener("change", () => live.notify());
    stream.addEventListener("open", () => { if (opened) live.notify(); opened = true; }); // after a dropped connection, catch up
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) live.notify(); }); // a phone that slept missed things
  window.addEventListener("online", () => live.notify());
  setInterval(() => { if (!document.hidden && liveDown) live.notify(); }, 45_000);
}

async function act(fn: () => Promise<unknown>, done: string) {
  try {
    await fn();
    status(done);
    await refresh();
  } catch (e) {
    status(e instanceof ApiError ? e.problems.join("; ") : (e as Error).message, true);
  }
}

// -- wiring ----------------------------------------------------------------------

/** Bottom tab bar (phones): To-dos, Projects, Notes, Timeline, Changes; Filters and More open as sheets. */
function onTab(t: string) {
  if (t === "todos" || t === "pages") { void go(tabPatch(t), { reload: true }); return; }
  if (t === "feed") {
    if (nav.mode === "tasks") void go({ mode: "timeline", sheet: null }, { reload: true });
    else { closePanel(); void go({ sheet: null }, { reload: true }); }
    return;
  }
  if (t === "filters" || t === "more") { void go({ sheet: nav.sheet === t ? null : (t as "filters" | "more") }); return; }
  if (t === "changes") { void go({ sheet: null }); void showChanges(); return; }
}

function wireTabs() {
  $("sheet-scrim").addEventListener("click", () => void go({ sheet: null }));
  document.addEventListener("memr:close-sheets", () => void go({ sheet: null })); // Settings opens over a sheet
  document.querySelectorAll<HTMLElement>("[data-tl-view]").forEach((b) => b.addEventListener("click", () => { closePanel(); void go({ tlView: b.dataset.tlView as "feed" | "graph", sheet: null }, { reload: true }); }));
  document.querySelectorAll<HTMLElement>("[data-switch-view]").forEach((b) => b.addEventListener("click", () => { closePanel(); const list = b.dataset.switchView === "list"; void go(switchesMode() ? { mode: list ? "timeline" : "tasks", sheet: null } : { section: list ? "events" : "tasks", sheet: null }, { reload: true }); }));
  document.querySelectorAll<HTMLElement>("[data-tab]").forEach((b) => b.addEventListener("click", () => onTab(b.dataset.tab!)));
  // Choosing something from the More sheet closes it.
  $("more-sheet").addEventListener("click", (ev) => { if ((ev.target as HTMLElement).closest("button")) void go({ sheet: null }); });
  $("search-toggle").addEventListener("click", () => {
    document.body.classList.toggle("search-open");
    if (document.body.classList.contains("search-open")) $<HTMLInputElement>("q").focus();
  });
  phoneQuery.addEventListener("change", () => { syncChrome(); void go({}, { reload: true }); });
}

/** The event views follow the lane filters, the Detail menu and Hide sensitive. */
const reloadEventViews = () => { if (mainView(nav, wide()) !== "notes") void loadMain({ quiet: false }); };

function wire() {
  $("lanes").addEventListener("change", (ev) => {
    const box = ev.target as HTMLInputElement;
    if (box.checked) hiddenLanes.delete(box.value);
    else hiddenLanes.add(box.value);
    store.set("lt.hiddenLanes", JSON.stringify([...hiddenLanes]));
    renderLanes();
    lastQuery = "";
    reloadEventViews();
  });
  const level = $<HTMLSelectElement>("level");
  level.value = levelChoice;
  level.addEventListener("change", () => {
    levelChoice = level.value;
    store.set("lt.level", levelChoice);
    lastQuery = "";
    reloadEventViews();
  });
  const sens = $<HTMLInputElement>("hide-sensitive");
  sens.checked = hideSensitive;
  sens.addEventListener("change", () => {
    hideSensitive = sens.checked;
    store.set("lt.hideSensitive", hideSensitive ? "1" : "0");
    syncItems();
    reloadEventViews();
    if (!panel.hidden) closePanel();
  });
  wireSearch();
  wireKeyboard({ search() {
    document.body.classList.add("search-open"); // on a phone the box is hidden until asked for
    const q = $<HTMLInputElement>("q");
    q.focus();
    q.select();
  } });
  // ("toggle" does not bubble)
  tasksEl.addEventListener("toggle", (ev) => {
    const card = ev.target as HTMLDetailsElement;
    if (!card.isConnected || !card.dataset.roleCard) return;
    if (card.open) openRoleCards.add(card.dataset.roleCard); else openRoleCards.delete(card.dataset.roleCard);
  }, true);
  $("show-gaps").addEventListener("click", () => void showGaps());
  $("show-details").addEventListener("click", () => void showDetails());
  $("show-changes").addEventListener("click", () => void showChanges());
  $("show-notes").addEventListener("click", () => void showNotesPanel());
  $("fit").addEventListener("click", () => fitLife());
  $("add-event").addEventListener("click", () => void addEvent());
  $("close").addEventListener("click", () => closePanel());
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    const menu = document.querySelector<HTMLDetailsElement>(".page-menu[open]");
    if (menu) { menu.open = false; menu.querySelector("summary")?.focus(); return; }
    if (!panel.hidden) closePanel();
  });
  // A page's ⋯ menu closes on a click anywhere else, and after one of its items is chosen.
  document.addEventListener("click", (ev) => {
    for (const m of document.querySelectorAll<HTMLDetailsElement>(".page-menu[open]")) {
      const t = ev.target as Node;
      if (!m.contains(t) || (t instanceof Element && t.closest(".page-menu-items button"))) m.open = false;
    }
  });
  // Retry on an error: the panel's own, or whatever the main view was loading.
  document.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest("[data-retry]");
    if (!b) return;
    if (panel.contains(b)) panelRetry?.(); else void loadMain({ quiet: false });
  });
  // A refresh that was held back because a form had the focus runs once it is left.
  tasksEl.addEventListener("focusout", () => { if (tasksDeferred) { tasksDeferred = false; void loadMain({ quiet: true }); } });
  panel.addEventListener("focusout", () => live.settled());

  for (const root of [body, tasksEl]) root.addEventListener("change", (ev) => {
    const el = ev.target as HTMLInputElement;
    if (el.dataset.noteToggle) void setTodoStatus(el.dataset.noteToggle, el.checked, "list");
    else if (el.dataset.taskToggle) void setEventTask(el.dataset.taskToggle, el.dataset.eventId!, el.checked);
    else if (el.dataset.pictureInput) void changePicture(el.dataset.pictureInput, el.files?.[0], el);
  });
  for (const root of [body, tasksEl]) root.addEventListener("submit", (ev) => {
    const form = ev.target as HTMLFormElement;
    if (form.dataset.eventTaskAdd) { ev.preventDefault(); void addEventTask(form.dataset.eventTaskAdd, new FormData(form)); return; }
    if (form.id !== "note-add") return;
    ev.preventDefault();
    void addNote(new FormData(form));
  });
  for (const root of [body, tasksEl, sideEl]) root.addEventListener("click", (ev) => {
    const el = (ev.target as HTMLElement).closest("button");
    if (!el) return;
    const d = el.dataset;
    if (d.event) void showEvent(d.event);
    else if (d.entity) void showEntity(d.entity);
    else if (d.mark) void act(() => api.markDate(d.mark!, d.to as "good_enough" | "needs_date"), "Saved").then(() => showEvent(d.mark!, false));
    else if (d.unflag) void act(() => api.flagDetail(d.unflag!, null), "Saved").then(() => showEvent(d.unflag!, false));
    else if (d.edit) void editEvent(d.edit);
    else if (d.editEntity) void (currentEntity?.id === d.editEntity
      ? Promise.resolve(currentEntity) : api.entity(d.editEntity)).then((en) => openEntityEditor(editorContext, en))
      .catch((err: Error) => status(err.message, true));
    else if (d.addInside) void addEvent(d.addInside);
    else if (d.picturePick) (el.closest(".picture-bar")?.nextElementSibling as HTMLInputElement | null)?.click();
    else if (d.pictureRemove) void dropPicture(d.pictureRemove);
    else if (d.undo) void act(() => api.revert(Number(d.undo)), "Undone").then(() => showChanges());
    else if (d.todoView) void notesGo({ todoView: d.todoView as TodoView });
    else if (d.treeToggle !== undefined) setFolded(el.closest(".tree-item")!, !el.closest(".tree-item")!.classList.contains("collapsed"));
    else if (d.treeAll) for (const id of (d.ids ?? "").split(" ")) {
      const item = el.closest("#tasks, #panel-body")?.querySelector<HTMLElement>(`.tree-item[data-tree-id="${CSS.escape(id)}"]`);
      if (item) setFolded(item, d.treeAll === "collapse");
    }
    else if (d.crumbsUnfold !== undefined) {
      const trail = el.closest(".crumbs");
      trail?.classList.remove("folded");
      trail?.querySelector<HTMLElement>(".crumb-folded .crumb")?.focus(); // the "…" button is gone: keep focus in the trail
    }
    else if (d.treeDone !== undefined) void notesGo({ treeShowDone: !nav.treeShowDone });
    else if (d.todoWho !== undefined) void notesGo({ todoWho: d.todoWho });
    else if (d.showMore) showMoreRows(d.showMore);
    else if (d.place) void go(tabPatch(d.place as "todos" | "pages"), { reload: true });
    else if (d.pagesHome !== undefined) void go({ place: "pages", pageId: null }, { closePanel: false });
    else if (d.sideToggle) toggleSide(d.sideToggle);
    else if (d.pictureMenu) { el.closest("details")?.removeAttribute("open"); tasksEl.querySelector<HTMLInputElement>(`input[data-picture-input="${CSS.escape(d.pictureMenu)}"]`)?.click(); }
    else if (d.addRole) void addRole(d.addRole as ShownRole);
    else if (d.todoToggle) void setTodoStatus(d.todoToggle, ["open", "in_progress"].includes(((currentEntity?.meta as { status?: string } | undefined)?.status ?? "open")), "entity");
    else if (d.claim) void claimTodo(d.claim);
    else if (d.release) void releaseTodo(d.release, d.stale === "1");
    else if (d.deleteEntity) void deleteEntity(d.deleteEntity);
    else if (d.expiredAct) void decideExpired(d.id!, d.expiredAct as "done" | "archive" | "delete");
  });
}

// -- start -----------------------------------------------------------------------

/** The header's Tasks | Timeline switch: memrd opens the Timeline (the graph) as a mode; the hosted app keeps a list of events inside Tasks. */
const switchesMode = () => caps().view_switch !== "section";
/** Whether a change can be undone from Recent changes. */
const canUndo = () => caps().undo !== false;

/** Start the app. `configureHost()` must have been called: it says where the data lives and what the deployment offers. */
export function startApp() {
  registerServiceWorker();
  document.body.classList.toggle("switch-mode", switchesMode());
  document.body.classList.toggle("no-undo", !canUndo());
  $("signout").addEventListener("click", () => void ext().signOut?.());
  if (!ext().signOut) $("signout").hidden = true;
  // 1. Everything the person can touch is live before any request is made: the tab bar, the chips, search. Taps act at once.
  feed = new Feed($("feed"), {
    kinds: {
      onKind: (k) => { feedKind = k; feedSig = ""; feed.setKind(k); void loadFeed({ quiet: false }); },
      onAddEvent: () => void addEvent(),
      onAddEntity: (k, name) => void addFeedEntity(k, name),
      onSelectEntity: (id) => void showEntity(id),
      canAdd: () => canKeepLifeData,
    },
    onSelect: (id) => void showEvent(id, false),
    describeDates,
    onShowEverything: () => { const sel = $<HTMLSelectElement>("level"); sel.value = "3"; sel.dispatchEvent(new Event("change")); },
  });
  syncChrome();
  wireTabs();
  wire();
  wireSideResize();
  window.addEventListener("hashchange", openFromHash);
  const openSettings = initSettings(async () => { resetEntityCache(); await loadLanes(); await refresh(); });
  $("open-settings").addEventListener("click", () => openSettings());
  if (caps().mode === "selfhost") watchForUpdate($("open-settings")); // a dot on Settings while a newer version exists
  const handle: AppHandle = {
    status,
    setCanPrivate,
    refresh: async () => { resetEntityCache(); await loadLanes(); await refresh(); },
    openSettings: (tab) => openSettings(tab),
  };

  // 2. The first page is requested now, and what sits beside it (lanes, counts) in parallel; none of them waits for another.
  const first = loadMain({ quiet: false });
  void loadLanes();
  if (!(nav.place === "pages" && !nav.pageId)) void first.then(() => loadSidebar()); // the outline loads every page itself
  sideStarted = true; // from now on a sidebar shown without its pages loads them (e.g. after starting on the Timeline)
  if (nav.mode === "timeline") ensureTimelineUi();
  openFromHash();

  // 3. Once the first page has answered (or a few seconds passed), the extras that must not compete with it.
  let extras = false;
  const startExtras = () => {
    if (extras) return;
    extras = true;
    void Promise.resolve(ext().ready?.(handle)).catch(() => {});
    if (nav.mode === "timeline") void api.limits().then((l) => l && applyLimits(l)).catch(() => {});
    startLiveUpdates();
  };
  void first.then(startExtras, startExtras);
  setTimeout(startExtras, 4000);
}
