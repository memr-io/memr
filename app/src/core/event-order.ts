// The order of a list of events on a page ("On the timeline", "Inside this"): oldest first, as the server sends them, or
// newest first.
type Dated = { start?: string | null };

/** The events newest first or oldest first, given oldest first. Those with no date stay last either way. */
export function inOrder<T extends Dated>(events: T[], newestFirst: boolean): T[] {
  if (!newestFirst) return events;
  return [...events.filter((e) => e.start).reverse(), ...events.filter((e) => !e.start)];
}

/** Where the choice is kept, one per kind of list: a trip's days read best oldest first even for someone who likes a
 *  person's events newest first. */
export const orderKey = (list: string) => `memr.newest-first.${list}`;
