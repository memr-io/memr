// What an autocompleting field offers for what is typed: words already used elsewhere, best match first. Pure (no React).
import { matchScore } from "./editor-data.js";

/** Common words for what kind of person, place or organization it is, offered after the ones already used. */
export const COMMON_SUBKINDS: Record<string, string[]> = {
  person: ["family", "friend", "spouse", "partner", "parent", "child", "sibling", "cousin", "coworker", "neighbor", "classmate", "bandmate", "teacher", "doctor"],
  place: ["home", "city", "town", "neighborhood", "country", "venue", "restaurant", "bar", "park", "school", "office", "hospital", "store"],
  org: ["job", "school", "band", "club", "team", "charity", "church", "bank", "clinic"],
};

/** Each word once (whatever its case), the most used first, then `more` that nobody has used yet, in its own order. */
export function wordsByUse(used: (string | null | undefined)[], more: string[] = []): string[] {
  const seen = new Map<string, { word: string; n: number }>();
  for (const u of used) {
    const word = (u ?? "").trim();
    if (!word) continue;
    const had = seen.get(word.toLowerCase());
    if (had) had.n++; else seen.set(word.toLowerCase(), { word, n: 1 });
  }
  return [...[...seen.values()].sort((a, b) => b.n - a.n || a.word.localeCompare(b.word)).map((x) => x.word), ...more.filter((m) => !seen.has(m.toLowerCase()))];
}

/** Up to `limit` of `words` for what was typed (the first ones when nothing is), without `taken` or what is typed out in full. */
export function matchWords(words: string[], typed: string, taken: string[] = [], limit = 6): string[] {
  const q = typed.trim().toLowerCase();
  const skip = new Set([...taken.map((x) => x.trim().toLowerCase()), q]);
  const left = words.filter((w) => !skip.has(w.toLowerCase()));
  if (!q) return left.slice(0, limit);
  // letters merely in order (a 4) is too loose for short words
  return left.map((w, i) => ({ w, i, s: matchScore(w, q) })).filter((x) => x.s >= 0 && x.s < 4).sort((a, b) => a.s - b.s || a.i - b.i).slice(0, limit).map((x) => x.w);
}

/** A comma separated list being typed: the part after the last comma, and what comes before it. */
export function lastPart(value: string): { before: string[]; typed: string } {
  const parts = value.split(",");
  return { typed: parts[parts.length - 1].trim(), before: parts.slice(0, -1).map((x) => x.trim()).filter(Boolean) };
}
/** The list with the part being typed replaced by `word`, ready for the next one. */
export const withPart = (value: string, word: string): string => `${[...lastPart(value).before, word].join(", ")}, `;

/** Up to `limit` entries for what was typed, best match first; all in their own order (the first ones) when nothing is. */
export function matchEntries<T extends { id: string; name: string }>(all: T[], typed: string, limit = 8): T[] {
  const q = typed.trim().toLowerCase();
  if (!q) return all.slice(0, limit);
  return all.map((o, i) => ({ o, i, s: matchScore(o.name.trim(), q) })).filter((x) => x.s >= 0).sort((a, b) => a.s - b.s || a.i - b.i).slice(0, limit).map((x) => x.o);
}
