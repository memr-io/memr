// The event lanes of the namespace being viewed. The eight built-ins are the default; the hosted app loads the
// namespace's own list (renamed, hidden or custom lanes) and calls setLanes before anything is drawn.

export interface LaneDef { key: string; label: string; color?: string | null; position: number; hidden: boolean; builtin: boolean }

const BUILTIN: [string, string][] = [
  ["life", "Life"], ["home", "Homes"], ["education", "School"], ["career", "Career"],
  ["relationship", "Relationships"], ["band", "Bands"], ["travel", "Travel"], ["other", "Other"],
];
export const DEFAULT_LANES: LaneDef[] = BUILTIN.map(([key, label], position) => ({ key, label, position, hidden: false, builtin: true }));

// Colors for custom lanes that were not given one.
const PALETTE = ["#7b61c9", "#2a9d8f", "#c0392b", "#3b82c4", "#b5651d", "#8e44ad", "#d6336c", "#4d8f3a"];

let defs: LaneDef[] = DEFAULT_LANES;
const STYLE_ID = "lane-styles";
let sheet: CSSStyleSheet | null = null;

/**
 * The hosted site's content security policy (style-src 'self') blocks <style> elements written from script, so a
 * custom lane would get no color there. A constructed stylesheet is not blocked; the <style> is the fallback for
 * browsers without one.
 */
function applySheet(text: string) {
  if (typeof CSSStyleSheet !== "undefined" && "adoptedStyleSheets" in document) {
    try {
      sheet ??= new CSSStyleSheet();
      sheet.replaceSync(text);
      if (!document.adoptedStyleSheets.includes(sheet)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      return;
    } catch { /* fall back below */ }
  }
  let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!el) { el = document.createElement("style"); el.id = STYLE_ID; document.head.appendChild(el); }
  el.textContent = text;
}

/** Use this namespace's lanes: order, labels, and the colors custom lanes (or recolored built-ins) need. */
export function setLanes(list: LaneDef[]) {
  defs = [...list].sort((a, b) => a.position - b.position || a.key.localeCompare(b.key));
  if (typeof document === "undefined") return;
  const rules: string[] = [];
  defs.forEach((l, i) => {
    const color = l.color ?? (l.builtin ? null : PALETTE[i % PALETTE.length]);
    if (l.builtin && !color) return; // the stylesheet already knows it
    rules.push(`:root, :root[data-theme] { --lane-${l.key}: ${color}; }`);
    rules.push(`.lane-${l.key} { --lane: var(--lane-${l.key}); }`);
  });
  applySheet(rules.join("\n"));
}

/** Lane keys in the namespace's order, without the hidden ones. */
export const laneOrder = (): string[] => defs.filter((l) => !l.hidden).map((l) => l.key);
/** Every lane the namespace has, hidden or not, in order. */
export const allLanes = (): LaneDef[] => defs;
export const laneLabel = (key: string): string => defs.find((l) => l.key === key)?.label ?? key;
/** [key, label] pairs for a lane picker: the visible lanes, plus `keep` (an event's current lane) if it is hidden. */
export const laneOptions = (keep?: string | null): [string, string][] =>
  defs.filter((l) => !l.hidden || l.key === keep).map((l): [string, string] => [l.key, l.label]);
