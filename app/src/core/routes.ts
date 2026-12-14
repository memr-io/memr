// The new app's addresses. Pure (no React, no imports) so it can be tested with plain node.
//
// The old app kept its place in query parameters and the hash (`?tab=pages`, `?timeline=1`, `#entity=<id>`); the new app uses
// paths, which are real URLs on the web and deep links on a phone:
//   /todos                  my to-dos (?view=open|plan|done, ?who=)
//   /pages, /pages/<id>     the outline of pages, one page
//   /timeline, /timeline/graph, /timeline/calendar (?m=YYYY-MM, ?d=YYYY-MM-DD)
//   /people                 people, places and orgs (?kind=person|place|org)
//   /event/<id>, /entry/<id>  one event, one note of any kind
//   /changes, /settings, /search?q=

export type Tab = "todos" | "pages" | "timeline" | "people" | "changes" | "settings";

/** The app's views, in the order the tab bar (a sidebar on wide screens) shows them. `route` is the screen in app/ that holds the
 * view: pages and timeline are folders, so a page or the graph keeps its view lit. Six: past that a phone's tab bar would need "More". */
export const TABS: { tab: Tab; route: string; label: string }[] = [
  { tab: "todos", route: "todos", label: "To-dos" },
  { tab: "pages", route: "pages", label: "Pages" },
  { tab: "timeline", route: "timeline", label: "Timeline" },
  { tab: "people", route: "people", label: "People" },
  { tab: "changes", route: "changes", label: "Changes" },
  { tab: "settings", route: "settings", label: "Settings" },
];

/** Screens that are opened from a view rather than being one: no tab of their own. */
export const UNTABBED = ["index", "search", "event", "entry"];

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
  if (tab === "pages" || tab === "projects" || tab === "notes") return "/pages";
  return "/todos";
}
