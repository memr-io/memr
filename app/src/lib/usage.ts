// Settings > Usage: how the notes are being found, from the service's usage log (ids, counts and sizes, and the words of searches
// that found nothing, shown only to whoever searched): which notes are read, how big they are, which searches missed and what
// they asked for, how many calls a visit takes, and what to change about it.
import { api } from "./api.js";
import { caps } from "./host.js";

export interface UsageNote { id: string; name: string; kind: string; size: number; reads: number; visits: number; bytes_served: number; surfaced: number; last_read: string }
export interface UsageVisit { visit: string; calls: number; bytes: number; searches: number; empty_searches: number; reads: number; notes_read: number; first_at: string; last_at: string; client_session: boolean }
export interface UsageSuggestion {
  action: "promote" | "split" | "merge" | "retitle" | "hard_to_find" | "unread";
  ids: string[];
  names: string[];
  /** For retitle: what the searches that missed it looked for (yours only). */
  words?: string[];
  reason: string;
}
export interface UsageReport {
  days: number;
  /** False when the service keeps no log (MEMR_TOOL_STATS=off). */
  recording?: boolean;
  totals: { calls: number; bytes: number; searches: number; empty_searches: number; errors: number; visits: number; calls_per_visit: number | null };
  notes: UsageNote[];
  /** recent: the latest empty searches; `words` only on your own, and only where the service keeps them. */
  empty_searches: { count: number; of_searches: number; recent: { at: string; visit: string; words?: string }[] };
  visits: UsageVisit[];
  suggestions: UsageSuggestion[];
  /** The service keeps the words of empty searches (older services keep none). */
  keeps_words?: boolean;
}

export const fmtBytes = (n: number): string => (n < 1000 ? `${n} B` : n < 1_000_000 ? `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)} kB` : `${(n / 1_000_000).toFixed(1)} MB`);

const ACTIONS: Record<UsageSuggestion["action"], string> = {
  promote: "Promote to core",
  split: "Split",
  merge: "Merge",
  retitle: "Retitle",
  hard_to_find: "Make easier to find",
  unread: "Clarify or drop",
};

/** Which app a visit was, from a session id that starts with its name ("claude.1f3c…"); an id alone says nothing to a person. */
const visitApp = (v: UsageVisit): string => {
  const name = v.client_session ? v.visit.match(/^([a-z][a-z0-9_-]*)\.[0-9a-f-]{16,}$/i)?.[1] : "";
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : "An assistant";
};

/** What the tab says, from a report (pure, so it can be tested). */
export function describeUsage(r: UsageReport) {
  const t = r.totals;
  const pct = t.searches ? Math.round((100 * t.empty_searches) / t.searches) : 0;
  return {
    empty: t.calls === 0,
    notice: r.recording === false ? "The usage log is switched off on this install (MEMR_TOOL_STATS=off), so nothing new is recorded." : "",
    headline: t.calls === 0
      ? `No tool calls in the last ${r.days} days.`
      : `${t.calls} tool calls in ${t.visits} visit${t.visits === 1 ? "" : "s"} over the last ${r.days} days${t.calls_per_visit != null ? ` (${t.calls_per_visit} per visit)` : ""}, ${fmtBytes(t.bytes)} returned.`,
    searches: t.searches === 0 ? "No searches yet." : `${t.empty_searches} of ${t.searches} searches found nothing (${pct}%).`,
    notes: r.notes.map((n) => ({ id: n.id, name: n.name, size: fmtBytes(n.size), reads: n.reads, served: fmtBytes(n.bytes_served), surfaced: n.surfaced })),
    suggestions: r.suggestions.map((s) => ({ ids: s.ids, label: ACTIONS[s.action] ?? s.action, names: s.names.join(" + "), reason: s.reason, words: s.words ?? [] })),
    /** What your recent empty searches asked for, newest first, each once. */
    missedWords: [...new Set(r.empty_searches.recent.map((e) => e.words ?? "").filter(Boolean))],
    privacy: r.keeps_words
      ? "The log keeps 45 days of ids, counts and sizes, never note text. For a search that found nothing it also keeps the words searched for, and only you see your own."
      : "The log keeps ids, counts and sizes only, never note text or what was searched for, so a missed search shows up as a count and a time, not as its words.",
    visits: r.visits.map((v) => ({
      who: v.client_session ? v.visit : `${v.visit.replace("visit-", "Visit ")} (no session id)`,
      calls: v.calls, searches: v.searches, empty: v.empty_searches, notesRead: v.notes_read, bytes: fmtBytes(v.bytes), app: visitApp(v), at: v.last_at,
    })),
  };
}

export interface SuggestionGroup { label: string; advice: string; items: { ids: string[]; names: string; fact: string }[] }

/** The suggestions by what they say to do. A reason is a fact about the notes, then ": " and what follows from it; when that second part is
 *  the same all through a group it is its `advice`, said once. */
export function suggestionGroups(list: { ids: string[]; label: string; names: string; reason: string }[]): SuggestionGroup[] {
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  return [...new Set(list.map((s) => s.label))].map((label) => {
    const group = list.filter((s) => s.label === label);
    const tail = (s: string) => { const i = s.indexOf(": "); return i < 0 ? "" : s.slice(i + 2); };
    const advice = tail(group[0].reason), same = !!advice && group.every((s) => tail(s.reason) === advice);
    return { label, advice: same ? `${cap(advice).replace(/\.$/, "")}.` : "", items: group.map((s) => ({ ids: s.ids, names: s.names, fact: cap(same ? s.reason.slice(0, s.reason.indexOf(": ")) : s.reason) })) };
  });
}

/** Whether this deployment has a usage report to show: its capabilities say so and its data client can fetch one. */
export const hasUsageReport = (): boolean => caps().usage_report === true && typeof api.usageReport === "function";
