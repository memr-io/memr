// Partial dates: YYYY, YYYY-MM or YYYY-MM-DD.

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
