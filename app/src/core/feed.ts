// The timeline as a list: pure helpers (no React) so plain node can test them.
import type { EventSummary } from "./shared";

/** Group events by the year they start, in the order given. Undated events (no start) are left out: the list is by date. */
export function byYear(events: EventSummary[]): { year: string; events: EventSummary[] }[] {
  const out: { year: string; events: EventSummary[] }[] = [];
  for (const e of events) {
    if (!e.start) continue;
    const y = e.start.slice(0, 4);
    const last = out[out.length - 1];
    if (last?.year === y) last.events.push(e); else out.push({ year: y, events: [e] });
  }
  return out;
}

/** What one change did, in words. */
export const ACTION: Record<string, string> = { create: "Added", update: "Edited", delete: "Removed", revert: "Undid a change to" };
/** Note ids carry their kind; anything else in a change is an event. */
export const kindOfId = (id: string): string => /^(person|place|org|memory|project|topic|goal|note|todo|scratch):/.exec(id)?.[1] ?? "event";

export const addDays = (iso: string, days: number): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** The timeline's list in the order it is shown, given oldest first. What is coming up runs the same way as the years under it, so
 *  newest first reads down from the furthest ahead to the longest ago. The web's list and the phone's both take it from here. */
export function feedOrder<T>(feed: { past: T[]; upcoming: T[] }, oldestFirst: boolean): { past: T[]; upcoming: T[] } {
  return oldestFirst ? feed : { past: [...feed.past].reverse(), upcoming: [...feed.upcoming].reverse() };
}

/** Events to load: from one day to another, down to an importance. */
export type Ask = { from: string; to: string; min: number };
/** Whether what `a` loads has all of `b` in it, at the same detail. */
export const covers = (a: Ask, b: Ask) => a.min === b.min && a.from <= b.from && a.to >= b.to;
