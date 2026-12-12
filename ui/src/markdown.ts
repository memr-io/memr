// Render an event's or entity's markdown detail safely.
import DOMPurify from "dompurify";
import { marked } from "marked";
import { normalizeText } from "./normalize.js";
import { WIKILINK } from "./plain.js";

export { plain } from "./plain.js";

/** Where each [[target]] points, keyed by the lower-cased target, as the API sends it. */
export type Mentions = Record<string, { id: string; kind: string; title: string } | null>;

// Raw HTML typed into a detail is shown as text. The one exception is the placeholder span we
// emit ourselves for an unresolved wikilink.
const OWN_SPAN = /^(<span class="wikilink missing" title="No entry with this name yet">|<\/span>)$/;
const renderer = new marked.Renderer();
renderer.html = ({ text }) => (OWN_SPAN.test(text) ? text : escapeHtml(text));

export function renderMarkdown(text: string, mentions: Mentions = {}): string {
  const withLinks = normalizeText(text).replace(WIKILINK, (_m, target: string, alias?: string) => {
    const label = (alias ?? target.split("/").pop() ?? target).trim();
    const to = mentions[target.trim().toLowerCase()];
    if (!to) return `<span class="wikilink missing" title="No entry with this name yet">${escapeHtml(label)}</span>`;
    return `[${label.replace(/[\[\]]/g, "")}](#${to.kind === "event" ? "event" : "entity"}=${to.id})`;
  });
  const html = marked.parse(withLinks, { async: false, gfm: true, breaks: true, renderer }) as string;
  // DOMPurify is a second guard on top of the escaping renderer above.
  return DOMPurify.sanitize(html, { FORBID_TAGS: ["style", "form", "input"], FORBID_ATTR: ["style"] });
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
