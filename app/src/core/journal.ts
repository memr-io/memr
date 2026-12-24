// The journal: small daily history, kept as events at importance 0. The timeline's list and graph leave it out; the calendar lists a
// day's entries under it, and the journal view all of them. Pure helpers (no React) so plain node can test them.
import type { DayPart } from "./calendar";
import type { Change, EventSummary } from "./shared";

/** What "Make important" sets: an ordinary event, shown in the timeline's list and found by search. */
export const IMPORTANT = 5;

export const isJournal = (e: { importance: number }) => e.importance === 0;

/** What an entry says: its whole text, and its details when they are something else. A long text is kept whole in the detail, with its
 *  beginning as the title. */
export function journalText(e: { title: string; detail?: string }): { text: string; more: string } {
  const detail = e.detail?.trim() ?? "";
  return detail.startsWith(e.title.replace(/…$/, "")) ? { text: detail, more: "" } : { text: e.title, more: detail };
}

/** Journal entries by the day (or month, or year) they are for, newest first; those of one day in the order given. */
export function byDay(events: EventSummary[]): { day: string; events: EventSummary[] }[] {
  const days = new Map<string, EventSummary[]>();
  for (const e of events) if (isJournal(e) && e.start) days.set(e.start, [...(days.get(e.start) ?? []), e]);
  return [...days].map(([day, es]) => ({ day, events: es })).sort((a, b) => b.day.localeCompare(a.day));
}

type OnDay = { e: EventSummary; part: DayPart };
/** A picked day's list in three: what happened on it, its journal, and what was only going on (begun earlier, or not over). */
export function daySections(items: OnDay[]): { happened: OnDay[]; journal: EventSummary[]; goingOn: OnDay[] } {
  const events = items.filter((x) => !isJournal(x.e));
  const goingOn = events.filter((x) => x.part === "middle" || x.part === "ongoing");
  return { happened: events.filter((x) => !goingOn.includes(x)), journal: items.filter((x) => isJournal(x.e)).map((x) => x.e), goingOn };
}

/** A row of Recent changes: one change, or a day's new journal entries together. */
export type ChangeRow = { change: Change } | { journal: Change[] };
const onlyJournal = (c: Change) => !c.reverted && c.entries.length > 0 && c.entries.every((e) => e.journal && e.action === "create");

/** Recent changes with each day's new journal entries as one row, where the newest of them was, so they do not bury the rest.
 *  `dayOf` names the day a change was made on. One entry alone stays as it is. */
export function groupJournal(changes: Change[], dayOf: (iso: string) => string): ChangeRow[] {
  const days = new Map<string, Change[]>();
  for (const c of changes) if (onlyJournal(c)) days.set(dayOf(c.at), [...(days.get(dayOf(c.at)) ?? []), c]);
  const rows: ChangeRow[] = [];
  for (const c of changes) {
    const group = onlyJournal(c) ? days.get(dayOf(c.at))! : [c];
    if (group.length === 1) rows.push({ change: c });
    else if (group[0] === c) rows.push({ journal: group });
  }
  return rows;
}
