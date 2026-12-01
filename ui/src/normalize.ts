// Pure text clean-up before markdown rendering (no DOM, so it can be unit-tested in plain node).

/**
 * Assistants sometimes write the two characters `\` `n` (and `\r\n`, `\t`) instead of real
 * line breaks. Turn those into real ones, but leave code spans and fenced blocks alone.
 */
export function normalizeText(text: string): string {
  const unescape = (s: string) => s.replace(/\\r\\n|\\n/g, "\n").replace(/\\t/g, "  ");
  return text
    .replace(/\r\n?/g, "\n")
    .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((part, i) => (i % 2 ? part : unescape(part)))
    .join("");
}
