// A text split into the pieces that are words of a search and the rest. Pure, for plain node tests.

/** `text` in pieces, in order, those matching a word of `query` (two letters or more, case ignored) marked hit. */
export function markWords(text: string, query: string): { text: string; hit: boolean }[] {
  const words = query.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!words.length || !text) return text ? [{ text, hit: false }] : [];
  const re = new RegExp(`(${words.sort((a, b) => b.length - a.length).join("|")})`, "giu");
  // split keeps what the group caught: the matches are every other piece, from the second
  return text.split(re).map((p, i) => ({ text: p, hit: i % 2 === 1 })).filter((p) => p.text);
}
