// Where a page sits: the trail of pages above it, and the fold chevron the outlines share.
// Pure (strings in, HTML out), so it can be tested without a DOM.
import { escapeHtml, plain } from "./markdown.js";

/** One step of a trail. `kind` "event" opens the event panel; anything else opens the page. `attr` overrides the button's data attribute (e.g. `data-pages-home`). */
export interface Crumb { id?: string; name: string; kind?: string; attr?: string }

/** Past this many steps the middle of a trail folds behind a "…" button: the first step and the last two stay. */
export const CRUMBS_SHOWN = 4;

const crumbButton = (c: Crumb): string => {
  const name = plain(c.name);
  const attr = c.attr ?? (c.id ? `data-${c.kind === "event" ? "event" : "entity"}="${escapeHtml(c.id)}"` : "");
  return `<button type="button" class="crumb" ${attr} title="${escapeHtml(name)}">${escapeHtml(name)}</button>`;
};

/**
 * A breadcrumb trail of the pages above the one shown. The page itself is left out: its title sits right below.
 * A long trail keeps its first step and its last two, and folds the rest behind a "…" button that unfolds it in place.
 */
export function crumbsHtml(trail: Crumb[], label = "Where this is"): string {
  if (!trail.length) return "";
  const fold = trail.length > CRUMBS_SHOWN;
  const items = trail.map((c, i) => {
    const folded = fold && i > 0 && i < trail.length - 2;
    return `<li${folded ? ' class="crumb-folded"' : ""}>${crumbButton(c)}</li>`;
  });
  if (fold) items.splice(1, 0, `<li class="crumb-more"><button type="button" class="crumb" data-crumbs-unfold aria-label="Show ${trail.length - 3} more" title="Show the whole path">…</button></li>`);
  return `<nav class="crumbs${fold ? " folded" : ""}" aria-label="${escapeHtml(label)}"><ol>${items.join("")}</ol></nav>`;
}

/** The open/close chevron of a hierarchy row; CSS turns it with the row's `collapsed` class. */
export const chevron = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M6 4l4 4-4 4"/></svg>';
