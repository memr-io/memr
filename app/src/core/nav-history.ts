// Where the app's Back goes. Pure (no React, no imports) so it can be tested with plain node.
//
// Each view is its own navigator (the tab navigator, and inside Notes a stack of its own), so router.back() steps back
// inside whichever navigator is deepest: after note A, a search and note B it went to note A, not to the search. This list
// keeps every address in the order it was shown, across views, and Back goes to the one before.

/** The addresses shown, oldest first; the last is the one on screen. */
export type Trail = string[];

/** How many addresses are kept: enough to walk back through a long session, small enough to forget the start of it. */
export const KEEP = 50;

/** The trail after `href` is shown: the one before it again (a Back, the browser's or ours) steps back; anything else is
 *  added. Showing the same address again (a re-render, a param that did not change) changes nothing. */
export function visit(trail: Trail, href: string): Trail {
  if (trail[trail.length - 1] === href) return trail;
  if (trail[trail.length - 2] === href) return trail.slice(0, -1);
  return [...trail, href].slice(-KEEP);
}

/** Where Back goes from the address on screen, or null when it was the first one shown. */
export function backTo(trail: Trail): string | null {
  return trail.length > 1 ? trail[trail.length - 2] : null;
}

/** An address from a path and its params, leaving out the params that are part of the path (a note's [id]), in a fixed
 *  order so the same place always gives the same address. */
export function hrefOf(path: string, params: Record<string, string | string[] | undefined>, inPath: string[]): string {
  const q = new URLSearchParams();
  for (const k of Object.keys(params).sort()) {
    const v = params[k];
    if (inPath.includes(k) || v === undefined) continue;
    for (const x of Array.isArray(v) ? v : [v]) q.append(k, x);
  }
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}

/** The names of a route's dynamic segments ("[id]", "[...rest]"), as its params know them. */
export function segmentParams(segments: string[]): string[] {
  return segments.flatMap((s) => /^\[(?:\.\.\.)?(.+)\]$/.exec(s)?.[1] ?? []);
}
