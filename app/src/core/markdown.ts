// Markdown before it is drawn: [[wikilinks]] become app links, and a link's target becomes an app address or a safe outside URL.
// Pure, so plain node can test it. Drawing is ui/Markdown.tsx (marked's lexer, our own React Native views, no HTML anywhere).
import { normalizeText } from "../lib/normalize.js";
import { WIKILINK } from "../lib/plain.js";

export type Mentions = Record<string, { id: string; kind: string; title: string } | null>;

/** Pages open as pages; to-dos, people, places and orgs as entries (lib/nav.ts isPageKind). */
const PAGE = new Set(["project", "note", "memory", "topic", "goal", "scratch"]);
export const entryPath = (kind: string, id: string): string =>
  kind === "event" ? `/event/${encodeURIComponent(id)}` : PAGE.has(kind) ? `/notes/${encodeURIComponent(id)}` : `/entry/${encodeURIComponent(id)}`;

/** The text with each [[target]] as a markdown link to its entry (`memr:<path>`), or `memr:missing` when it resolves to nothing. */
export function linkWikis(text: string, mentions: Mentions = {}): string {
  return normalizeText(text).replace(WIKILINK, (_m, target: string, alias?: string) => {
    const label = (alias ?? target.split("/").pop() ?? target).trim().replace(/[[\]]/g, "");
    const to = mentions[target.trim().toLowerCase()];
    return `[${label}](${to ? `memr:${entryPath(to.kind, to.id)}` : "memr:missing"})`;
  });
}

export type Target = { app: string } | { url: string } | { missing: true } | null;

/** Where a link goes: an app address, an outside http(s)/mailto URL, a missing wikilink, or nowhere (anything else, e.g. javascript:). */
export function linkTarget(href: string): Target {
  if (href === "memr:missing") return { missing: true };
  if (href.startsWith("memr:/")) return { app: href.slice(5) };
  const old = /^#(event|entity)=(.+)$/.exec(href); // the old app's in-page links
  if (old) return { app: `/${old[1] === "event" ? "event" : "entry"}/${encodeURIComponent(safeDecode(old[2]))}` };
  if (/^(https?:|mailto:)/i.test(href)) return { url: href };
  return null;
}

const safeDecode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

/** Widths for a table's columns, in points, from the plain text of each cell. Every row takes the same widths, so the columns
 *  line up however narrow the screen. A column is as wide as its longest cell up to `max` (then the text wraps), never narrower
 *  than its longest word, so a date or an amount never breaks. Wider tables scroll sideways. */
export function columnWidths(rows: string[][], { char = 7.5, pad = 14, min = 48, max = 220 } = {}): number[] {
  const n = Math.max(0, ...rows.map((r) => r.length));
  return Array.from({ length: n }, (_, k) => {
    const cells = rows.map((r) => (r[k] ?? "").trim());
    const full = Math.max(0, ...cells.map((s) => s.length));
    const word = Math.max(0, ...cells.flatMap((s) => s.split(/\s+/).map((w) => w.length)));
    return Math.round(Math.max(min, Math.min(full * char, max), word * char) + pad);
  });
}
