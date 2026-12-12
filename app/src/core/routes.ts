// The new app's addresses. Pure (no React, no imports) so it can be tested with plain node.
//
// The old app kept its place in query parameters and the hash (`?tab=pages`, `?timeline=1`, `#entity=<id>`); the new app uses
// paths, which are real URLs on the web and deep links on a phone:
//   /todos                  my to-dos (?view=open|plan|done, ?who=)
//   /pages, /pages/<id>     the outline of pages, one page
//   /timeline, /timeline/graph
//   /event/<id>, /entry/<id>  one event, one note of any kind
//   /changes, /settings, /search?q=

export type Tab = "todos" | "pages" | "timeline" | "graph" | "changes" | "settings";

export const TABS: { tab: Tab; href: string; label: string; icon: string }[] = [
  { tab: "todos", href: "/todos", label: "To-dos", icon: "✓" },
  { tab: "pages", href: "/pages", label: "Pages", icon: "▤" },
  { tab: "timeline", href: "/timeline", label: "Timeline", icon: "☰" },
  { tab: "graph", href: "/timeline/graph", label: "Graph", icon: "⌇" },
  { tab: "changes", href: "/changes", label: "Changes", icon: "↺" },
  { tab: "settings", href: "/settings", label: "Settings", icon: "⚙" },
];

/** Which tab is lit for a path (an open entry keeps the place it was opened from unknown, so none). */
export function tabFor(pathname: string): Tab | null {
  const p = pathname.replace(/\/+$/, "") || "/";
  if (p === "/todos") return "todos";
  if (p === "/pages" || p.startsWith("/pages/")) return "pages";
  if (p === "/timeline/graph") return "graph";
  if (p === "/timeline") return "timeline";
  if (p === "/changes") return "changes";
  if (p === "/settings") return "settings";
  return null;
}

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
