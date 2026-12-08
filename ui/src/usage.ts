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
    suggestions: r.suggestions.map((s) => ({ label: ACTIONS[s.action] ?? s.action, names: s.names.join(" + "), reason: s.reason, words: s.words ?? [] })),
    /** What your recent empty searches asked for, newest first, each once. */
    missedWords: [...new Set(r.empty_searches.recent.map((e) => e.words ?? "").filter(Boolean))],
    privacy: r.keeps_words
      ? "The log keeps 45 days of ids, counts and sizes, never note text. For a search that found nothing it also keeps the words searched for, and only you see your own."
      : "The log keeps ids, counts and sizes only, never note text or what was searched for, so a missed search shows up as a count and a time, not as its words.",
    visits: r.visits.map((v) => ({
      who: v.client_session ? v.visit : `${v.visit.replace("visit-", "Visit ")} (no session id)`,
      calls: v.calls, searches: v.searches, empty: v.empty_searches, notesRead: v.notes_read, bytes: fmtBytes(v.bytes),
    })),
  };
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function table(head: string[], rows: (string | number)[][]): HTMLTableElement {
  const t = el("table", "usage-table");
  const h = t.createTHead().insertRow();
  head.forEach((x) => h.append(Object.assign(el("th"), { textContent: x })));
  const b = t.createTBody();
  for (const r of rows) {
    const tr = b.insertRow();
    r.forEach((c, i) => { const td = tr.insertCell(); td.textContent = String(c); if (typeof c === "number" || i > 0) td.className = "num"; });
    tr.cells[0].className = "";
  }
  return t;
}

/** Draw the report into a Settings pane. Every name is set as text: nothing from a note is ever parsed as markup. */
export async function renderUsage(pane: HTMLElement, days = 30) {
  pane.replaceChildren(el("p", "hint", "Looking…"));
  let r: UsageReport;
  try { r = await api.usageReport!(days); } catch (e) { pane.replaceChildren(el("p", "ns-error", (e as Error).message)); return; }
  const d = describeUsage(r);
  const form = el("div", "settings-form usage");
  form.append(el("h3", "", "How your notes are found"));
  if (d.notice) form.append(el("p", "hint", d.notice));
  form.append(el("p", "", d.headline));
  if (!d.empty) {
    form.append(el("p", "", d.searches));
    if (d.missedWords.length) {
      const p = el("p", "usage-missed", "Your latest searches that found nothing: ");
      d.missedWords.forEach((w, i) => { if (i) p.append(", "); p.append(el("q", "", w)); });
      form.append(p);
    }
    if (d.suggestions.length) {
      form.append(el("h3", "", "Suggested changes"));
      const ul = el("ul", "usage-suggestions");
      for (const s of d.suggestions) {
        const li = el("li");
        li.append(el("strong", "", `${s.label}: `), document.createTextNode(`${s.names}. `), el("span", "hint", s.reason));
        ul.append(li);
      }
      form.append(ul);
    } else form.append(el("p", "hint", "Nothing to change yet: no note is read often enough to suggest it."));
    if (d.notes.length) {
      form.append(el("h3", "", "Notes read, by reads"), table(["Note", "Size", "Reads", "Returned", "In searches"], d.notes.map((n) => [n.name, n.size, n.reads, n.served, n.surfaced])));
    }
    if (d.visits.length) {
      form.append(el("h3", "", "Calls per visit"), table(["Visit", "Calls", "Searches", "Empty", "Notes read", "Returned"], d.visits.map((v) => [v.who, v.calls, v.searches, v.empty, v.notesRead, v.bytes])));
    }
    form.append(el("p", "hint", `${d.privacy} A visit is the client's session id when it sends one, otherwise a run of calls with no pause over 15 minutes.`));
  } else form.append(el("p", "hint", "Once an assistant has used your notes, this page shows which ones it reads, how big they are, and which searches miss."));
  pane.replaceChildren(form);
}

/** Whether this deployment has a usage report to show: its capabilities say so and its data client can fetch one. */
export const hasUsageReport = (): boolean => caps().usage_report === true && typeof api.usageReport === "function";
