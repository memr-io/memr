// How the phone app shows the timeline, set in its sheet (native/TimelineOptions.tsx) while the timeline is on screen behind it: every
// event or the main ones, and the list's order. A browser keeps these in the address (?all=1, ?order=oldest). The graph also takes
// its zoom buttons from the sheet, through `graph`.
import { useSyncExternalStore } from "react";

type View = { all: boolean; oldestFirst: boolean };
let view: View = { all: false, oldestFirst: false };
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
const get = () => view;

export const useTimelineView = (): View => useSyncExternalStore(subscribe, get, get);
export function setTimelineView(next: Partial<View>) {
  view = { ...view, ...next };
  listeners.forEach((f) => f());
}

export type GraphControls = { zoom: (factor: number) => void; fit: () => void };
/** The graph on screen, while there is one. */
export const graph: { now: GraphControls | null } = { now: null };
/** What to do in the journal box that opened the phone app's sheet, once the sheet has saved what was typed there. */
export const journalBox: { saved: null | (() => void) } = { saved: null };
/** The day picked on the phone app's calendar, for an event added from its header. */
export const calendarDay: { picked: string } = { picked: "" };
