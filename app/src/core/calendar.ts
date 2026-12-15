// The timeline as a calendar: pure helpers (no React) so plain node can test them. A month is a grid of whole weeks; an event
// is drawn on the days it covers when its dates are known to the day, and listed for the month when only the month is known.
import { addDays } from "./feed";
import type { EventSummary } from "./shared";

/** A day-precise event this long or shorter is drawn on every day it covers; a longer one only on its first and last day. */
export const SPAN_DAYS = 62;

const MONTH = /^(\d{4})-(\d{2})$/;

/** The month a `?m=` address names, or the month of `fallback` (a YYYY-MM-DD) when it names none. */
export function parseMonth(m: string | undefined, fallback: string): string {
  const r = m ? MONTH.exec(m) : null;
  return r && Number(r[2]) >= 1 && Number(r[2]) <= 12 ? m! : fallback.slice(0, 7);
}

/** The month `n` months after `ym` (n may be negative). */
export function shiftMonth(ym: string, n: number): string {
  const [y, m] = ym.split("-").map(Number);
  const i = y * 12 + (m - 1) + n;
  return `${String(Math.floor(i / 12)).padStart(4, "0")}-${String((i % 12) + 1).padStart(2, "0")}`;
}

/** Day of the week of a YYYY-MM-DD, 0 = Sunday. */
const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();

/** The weeks of a month as rows of seven days, starting on `weekStart` (0 Sunday, 1 Monday), padded with the days of the months
 * either side so every row is whole. Four to six rows. */
export function monthGrid(ym: string, weekStart = 0): string[][] {
  const first = `${ym}-01`;
  const next = `${shiftMonth(ym, 1)}-01`;
  let day = addDays(first, -((weekday(first) - weekStart + 7) % 7));
  const weeks: string[][] = [];
  while (day < next) {
    const week: string[] = [];
    for (let i = 0; i < 7; i++) { week.push(day); day = addDays(day, 1); }
    weeks.push(week);
  }
  return weeks;
}

/** Whole days from a to b (both YYYY-MM-DD). */
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** Which part of an event a day shows: all of it, its first day, a day inside it, its last day, or (on today only) an event
 * still going on that is not drawn on every day it covers (a long one, or one with no end yet). */
export type DayPart = "one" | "start" | "middle" | "end" | "ongoing";

/** A day that continues an event begun earlier: drawn with a dashed lane line. */
export const continues = (part: DayPart) => part === "middle" || part === "end" || part === "ongoing";

export interface MonthEvents {
  /** Events on each day of the grid, in the order given (the server sorts by start, then lane, then title). */
  days: Record<string, { e: EventSummary; part: DayPart }[]>;
  /** Events this month whose day is not known: dated to the month only. */
  sometime: EventSummary[];
}

/** Where a month's events go. `grid` is monthGrid's weeks, `ym` the month itself. Undated and year-only events are left out
 * (the list and the graph show them); so are long spans with no known day of their own here, like a job held for years,
 * except on `today` (YYYY-MM-DD, when given): an event known to the day that is still going on then is shown on it, and one
 * with no end yet that began at most SPAN_DAYS ago also on the days from its start up to today. A work ticket (a to-do
 * with a lane) is on each day it had activity instead, once a day. */
export function placeMonth(events: EventSummary[], grid: string[][], ym: string, today?: string): MonthEvents {
  const first = grid[0][0];
  const last = grid[grid.length - 1][6];
  const days: MonthEvents["days"] = {};
  for (const week of grid) for (const d of week) days[d] = [];
  const sometime: EventSummary[] = [];
  const put = (d: string, e: EventSummary, part: DayPart) => { if (d >= first && d <= last) days[d].push({ e, part }); };
  for (const e of events) {
    // a work ticket (a to-do on the timeline) is listed once on each day it had activity, not across its whole span
    if (e.kind === "todo") { for (const d of e.activity ?? []) put(d, e, "one"); continue; }
    if (!e.start) continue;
    if (e.start_precision === "month" || (e.start_precision == null && e.start.length === 7)) {
      if (e.start === ym) sometime.push(e);
      continue;
    }
    if (e.start.length !== 10) continue; // year only
    const end = e.end && e.end.length === 10 && e.end > e.start ? e.end : null;
    if (!end) {
      put(e.start, e, e.ongoing ? "start" : "one");
      if (e.ongoing && today && today > e.start) {
        if (daysBetween(e.start, today) <= SPAN_DAYS) for (let d = addDays(e.start, 1); d < today; d = addDays(d, 1)) put(d, e, "middle");
        put(today, e, "ongoing");
      }
      continue;
    }
    if (daysBetween(e.start, end) <= SPAN_DAYS) {
      for (let d = e.start > first ? e.start : first; d <= end && d <= last; d = addDays(d, 1)) put(d, e, d === e.start ? "start" : d === end ? "end" : "middle");
    } else {
      put(e.start, e, "start");
      if (today && today > e.start && today < end) put(today, e, "ongoing");
      put(end, e, "end");
    }
  }
  return { days, sometime };
}
