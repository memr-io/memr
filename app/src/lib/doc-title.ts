// The browser tab's title: what is on screen, then the namespace (where the host has several), then the app's name, e.g.
// "Kitchen remodel · Home · memr.io". A screen still loading (title "…") shows only the namespace and the app's name.

/** The tab title for a screen's title, the current namespace's name (if any) and the app's name. */
export function docTitle(page: string | null | undefined, namespace: string | null | undefined, brand: string): string {
  const p = page?.trim();
  const parts = [p && p !== "…" ? p : "", namespace?.trim() ?? "", brand].filter(Boolean);
  // the same name twice in a row says nothing ("memr · memr")
  return parts.filter((x, i) => x !== parts[i - 1]).join(" · ");
}
