// Titles and summaries as plain text (no DOM, no markdown library), shared with app/. markdown.ts re-exports `plain`.

// [[Title]] and [[Title|shown text]] link to other entries. The server resolves
// each target (by id or exact title); without a resolution (or when it matches
// nothing) the label shows as plain, muted text.
export const WIKILINK = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g;

/** Inline-only: links to their text, no markdown. For titles and summaries. */
export function plain(text: string): string {
  return text
    .replace(WIKILINK, (_m, target: string, alias?: string) => (alias ?? target.split("/").pop() ?? target).trim())
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1") // [text](target) and images
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/`([^`]+)`/g, "$1");
}
