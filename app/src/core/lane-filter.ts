// The timeline's lane picker: a row of lane chips above the list, the graph and the calendar. Turning a lane off takes its
// events out of all three views on this device only; it changes nothing in the namespace. Lanes hidden in Settings stay out
// of the views and the picker both. The choice is kept as the list of lanes turned off, so a lane added later shows.
import type { LaneDef } from "../lib/lanes.js";

/** The storage key the lanes turned off are kept under (the browser's storage on the web). */
export const LANES_OFF_KEY = "memr.timeline.lanesOff";

/** The lanes turned off, read from what was stored; anything unreadable counts as none. */
export function readLanesOff(raw: string | null | undefined): Set<string> {
  if (!raw) return new Set();
  try {
    const v: unknown = JSON.parse(raw);
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch { return new Set(); }
}

export const writeLanesOff = (off: ReadonlySet<string>) => JSON.stringify([...off].sort());

/** `off` with `key` turned on if it was off, or off if it was on. */
export function toggleLane(off: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(off);
  if (!next.delete(key)) next.add(key);
  return next;
}

/** `off` with every lane the picker offers turned off too. */
export const allLanesOff = (off: ReadonlySet<string>, offered: readonly LaneDef[]): Set<string> => new Set([...off, ...offered.map((l) => l.key)]);

/** The lanes the picker offers: the namespace's lanes in their order, leaving out those hidden in Settings and those with no
 * events (`withEvents`: the lanes the namespace has events in, plus those of the events on screen). */
export function pickerLanes(lanes: readonly LaneDef[], withEvents: Iterable<string>): LaneDef[] {
  const has = new Set(withEvents);
  return lanes.filter((l) => !l.hidden && has.has(l.key));
}

/** The events a view shows: none in a lane hidden in Settings or turned off in the picker. */
export function shownEvents<E extends { lane: string }>(events: readonly E[], lanes: readonly LaneDef[], off: ReadonlySet<string>): E[] {
  const hidden = new Set(lanes.filter((l) => l.hidden).map((l) => l.key));
  return events.filter((e) => !hidden.has(e.lane) && !off.has(e.lane));
}

/** The lanes with the picker's choice applied as Settings' hidden flag, for a view that lays out rows by lane. */
export const lanesWithOff = (lanes: readonly LaneDef[], off: ReadonlySet<string>): LaneDef[] =>
  lanes.map((l) => (off.has(l.key) && !l.hidden ? { ...l, hidden: true } : l));
