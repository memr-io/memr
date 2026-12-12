// Partial dates: YYYY, YYYY-MM or YYYY-MM-DD.
import type { EventSummary } from "./api.js";

/** Earliest and latest full day a partial date can mean. */
export function bounds(text: string): [string, string] {
  const parts = text.split("-");
  if (parts.length === 3) return [text, text];
  if (parts.length === 2) {
    const last = daysInMonth(Number(parts[0]), Number(parts[1]));
    return [`${text}-01`, `${text}-${String(last).padStart(2, "0")}`];
  }
  return [`${text}-01-01`, `${text}-12-31`];
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** An event's dates in words: "2014-03 → 2016", "2020 → now", every piece of one that happens in pieces. */
export function describeDates(e: Pick<EventSummary, "start" | "end" | "ongoing"> & { spans?: EventSummary["spans"] }): string {
  if (e.spans && e.spans.length > 1) return e.spans.map((s, i, all) => `${s.start} → ${s.end ?? (i === all.length - 1 && e.ongoing ? "now" : "")}`.trim()).join(", ");
  if (!e.start) return e.end ? `until ${e.end} (start unknown)` : "no date yet";
  if (e.end) return `${e.start} → ${e.end}`;
  if (e.ongoing) return `${e.start} → now`;
  return e.start;
}

/** Digits typed so far, laid out as a date: 2007, 2007-0, 2007-06-1. */
export function formatDigits(text: string): string {
  const d = text.replace(/\D/g, "").slice(0, 8);
  if (d.length <= 4) return d;
  if (d.length <= 6) return `${d.slice(0, 4)}-${d.slice(4)}`;
  return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`;
}
