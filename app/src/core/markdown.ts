// Markdown before it is drawn: [[wikilinks]] become app links, and a link's target becomes an app address or a safe outside URL.
// Pure, so plain node can test it. Drawing is ui/Markdown.tsx (marked's lexer, our own React Native views, no HTML anywhere).
import { normalizeText } from "../../../ui/src/normalize.js";
import { WIKILINK } from "../../../ui/src/plain.js";

export type Mentions = Record<string, { id: string; kind: string; title: string } | null>;

/** Pages open as pages; to-dos, people, places and orgs as entries (the same split as ui/'s isPageKind). */
const PAGE = new Set(["project", "note", "memory", "topic", "goal", "scratch"]);
export const entryPath = (kind: string, id: string): string =>
  kind === "event" ? `/event/${encodeURIComponent(id)}` : PAGE.has(kind) ? `/pages/${encodeURIComponent(id)}` : `/entry/${encodeURIComponent(id)}`;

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
  const old = /^#(event|entity)=(.+)$/.exec(href); // ui/'s in-page links
  if (old) return { app: `/${old[1] === "event" ? "event" : "entry"}/${encodeURIComponent(safeDecode(old[2]))}` };
  if (/^(https?:|mailto:)/i.test(href)) return { url: href };
  return null;
}

const safeDecode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
