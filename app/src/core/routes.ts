// The new app's addresses. Pure (no React, no imports) so it can be tested with plain node.
//
// The old app kept its place in query parameters and the hash (`?tab=pages`, `?timeline=1`, `#entity=<id>`); the new app uses
// paths, which are real URLs on the web and deep links on a phone:
//   /todos                  my to-dos (?view=open|plan|done, ?who=)
//   /notes, /notes/<id>     the outline of notes (?type= one type: project, person, place...), one note
//   /notes/entry/<id>       a person, place or org opened from the Notes explorer (the same page as /entry/<id>)
//   /timeline, /timeline/graph, /timeline/calendar (?m=YYYY-MM, ?d=YYYY-MM-DD), /timeline/journal
//   /pages/..., /people     old addresses: they redirect to /notes
//   /event/<id>, /entry/<id>  one event, one note of any kind
//   /changes, /settings, /search?q=
// and, for the phone's look (the phone app, and a narrow browser window):
//   /section/<id> one section of Settings, /add, /namespaces, /timeline-options, /section-sheet/<id> its sheets

export type Tab = "todos" | "notes" | "timeline" | "changes" | "settings";

/** The app's views, in the order the tab bar (a sidebar on wide screens) shows them. `route` is the screen in app/ that holds the
 * view: notes and timeline are folders, so a note or the graph keeps its view lit. Six at most: past that a phone's tab bar would need "More". */
export const TABS: { tab: Tab; route: string; label: string }[] = [
  { tab: "todos", route: "todos", label: "To-dos" },
  { tab: "notes", route: "notes", label: "Notes" },
  { tab: "timeline", route: "timeline", label: "Timeline" },
  { tab: "changes", route: "changes", label: "Changes" },
  { tab: "settings", route: "settings", label: "Settings" },
];

/** Screens that are opened from a view rather than being one: no tab of their own. */
export const UNTABBED = ["index", "search", "event", "entry", "pages", "people", "add", "namespaces", "section", "section-sheet", "timeline-options"];

/** Those that come up as a sheet over the page they were opened from. */
const SHEETS = new Set(["add", "namespaces", "timeline-options", "section-sheet"]);
export const isSheet = (route?: string): boolean => !!route && SHEETS.has(route);
/** The same by address. */
export const isSheetPath = (path: string): boolean => isSheet(path.split("/")[1]);

/** Where a view starts, which has its tab and so needs no Back. */
const VIEWS = new Set(["/", ...TABS.map((x) => `/${x.route}`), "/timeline/graph", "/timeline/calendar", "/timeline/journal"]);
export const isView = (path: string): boolean => VIEWS.has(path);

/** Where an address in the old app's form (a bookmark, a link an assistant wrote) goes in the new app. */
export function fromLegacy(search: string, hash: string): string {
  const h = /^#(event|entity)=(.+)$/.exec(hash);
  if (h) {
    let id: string;
    try { id = decodeURIComponent(h[2]); } catch { id = h[2]; }
    return `/${h[1] === "event" ? "event" : "entry"}/${encodeURIComponent(id)}`;
  }
  const q = new URLSearchParams(search);
  const settings = q.get("settings");
  if (settings !== null) return /^[a-z]+$/.test(settings) && settings !== "lanes" ? `/settings?tab=${settings}` : "/settings";
  if (q.get("timeline") === "1") return "/timeline";
  const tab = q.get("tab");
  if (tab === "pages" || tab === "projects" || tab === "notes") return "/notes";
  return "/todos";
}
