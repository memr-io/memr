// Dates as a person says them, for the phone app's rows: "Mar 3 – 8, 2031" for 2031-03-03 → 2031-03-08, "Tomorrow" for a due day.
// Pure, so it is tested on its own. As precise as the date is known (1996, Mar 1996, Mar 1, 1996), in the graph's month names.
type Dated = { start?: string | null; end?: string | null; ongoing?: boolean; spans?: { start: string | null; end?: string | null }[] };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const parts = (iso: string) => { const [y, m, d] = iso.split("-"); return { y, m: m ? MONTHS[Number(m) - 1] ?? m : "", d: d ? String(Number(d)) : "" }; };

/** One date. `inYear`: that year is said already (a heading), so it is left out. */
export function niceDate(iso: string, inYear?: string): string {
  const { y, m, d } = parts(iso);
  if (!m) return y;
  const day = d ? `${m} ${d}` : m;
  return y === inYear ? day : d ? `${day}, ${y}` : `${day} ${y}`;
}

function niceSpan(start: string, end: string | null | undefined, ongoing: boolean, inYear?: string): string {
  if (!end) return ongoing ? `${niceDate(start)} – now` : niceDate(start, inYear);
  if (end === start) return niceDate(start, inYear);
  const a = parts(start), b = parts(end);
  if (a.y !== b.y || !a.m || !b.m) return `${niceDate(start)} – ${niceDate(end)}`;
  const year = b.y === inYear ? "" : b.d ? `, ${b.y}` : ` ${b.y}`;
  if (a.m === b.m && a.d && b.d) return `${a.m} ${a.d} – ${b.d}${year}`;
  return `${niceDate(start, a.y)} – ${niceDate(end, b.y)}${year}`;
}

/** An event's dates; every piece of one that happens in pieces. */
export function niceDates(e: Dated, inYear?: string): string {
  if (e.spans && e.spans.length > 1) return e.spans.filter((s) => s.start).map((s, i, all) => niceSpan(s.start!, s.end, i === all.length - 1 && !!e.ongoing)).join(", ");
  if (!e.start) return e.end ? `until ${niceDate(e.end)}` : "No date yet";
  return niceSpan(e.start, e.end, !!e.ongoing, inYear);
}

/** A due day beside today: Today, Tomorrow, a weekday this week, else the date. */
export function dueWords(due: string, today: string): string {
  const days = Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  if (Number.isNaN(days)) return due;
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days === -1) return "Yesterday";
  if (days > 1 && days < 7) return DAYS[new Date(`${due}T00:00:00Z`).getUTCDay()];
  return niceDate(due, today.slice(0, 4));
}
