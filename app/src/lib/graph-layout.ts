// Which branch line each span of the timeline graph sits on. Pure (no DOM), so it can be tested.
//
// A "line" is one lane, or one org inside a lane: every span linked to ADT in the career lane
// shares ADT's line, spans linked to XYPRO share another, and spans with no org use the lane's
// default line. Lines are never shared between orgs, even when back-to-back or overlapping.
// Inside a line, spans that follow one another chain onto one branch; spans that overlap in
// time get an extra row (a sub-track) of their own, so branches never collide. Lines are
// stacked above the trunk: lane order first, then by first appearance, which keeps the order
// stable as you zoom and pan.

export interface LaneSpan {
  id: string;
  lane: string;
  /** Org id and name, or null for the lane's default line. */
  org: string | null;
  orgName: string | null;
  lo: number; loHi: number; // start window
  hiLo: number; hi: number; // end window
  ongoing: boolean;
  importance: number;
}

export interface Placed<S extends LaneSpan = LaneSpan> {
  span: S;
  line: Line;
  row: number;
  /** Vertical slot above the trunk, 0 = nearest. Set once tracks are assigned. */
  track: number;
  chainIn: boolean;
  prev: Placed<S> | null;
  next: Placed<S> | null;
}

export interface Line {
  key: string;
  lane: string;
  org: string | null;
  name: string | null;
  /** 0, 1, 2... among the lines of this lane: picks a subtle color variation. */
  variant: number;
  rows: number;
  /** First vertical slot, or -1 when nothing of this line is in view. */
  track0: number;
}

export interface LayoutOptions {
  /** Time to pixels. */
  x(t: number): number;
  /** Whether this lane gets a line per org (false: one line for the whole lane). */
  split(lane: string): boolean;
  /** Order of lanes, nearest the trunk first. */
  laneRank(lane: string): number;
  /** Same-line spans this close (ms) are one branch. */
  chainGap: number;
  /** Narrower spans on screen are drawn as dots, unless they chain onto a branch. */
  minPx: number;
  /** Whether a time range [a, b] is in view; lines wholly out of view take no track. */
  visible(a: number, b: number): boolean;
  /** The first track each line had in the last drawing: a line still in view stays there, and one coming in takes free room. */
  keep?: ReadonlyMap<string, number>;
  /** Lines past the edges, drawn ahead of a move. They get no track of their own: they share those there are, or add some up to `most`,
   *  wherever nothing else is on the track at that time. One that finds no room is left out. */
  beyond?: { visible(a: number, b: number): boolean; most: number };
}

export interface Layout<S extends LaneSpan = LaneSpan> {
  placed: Placed<S>[];
  /** Spans too short to branch: drawn as dots. */
  dots: S[];
  /** Lines that have a track, in vertical order (nearest the trunk first). */
  lines: Line[];
  /** Tracks used in all. */
  tracks: number;
}

/** Pixels between two lines that share a track. */
const APART = 24;

export const lineKey = (lane: string, org: string | null, split: boolean) => (split && org ? `${lane}\u0000${org}` : lane);

export function layoutLines<S extends LaneSpan>(input: S[], o: LayoutOptions): Layout<S> {
  const spans = [...input].sort((a, b) => a.lo - b.lo || b.importance - a.importance || b.hi - a.hi || a.id.localeCompare(b.id));
  const lines = new Map<string, Line>();
  const rowsOf = new Map<Line, Placed<S>[]>(); // last placed span on each row
  const placed: Placed<S>[] = [];
  const dots: S[] = [];
  const perLane = new Map<string, number>();

  for (const s of spans) {
    const split = o.split(s.lane);
    const key = lineKey(s.lane, s.org, split);
    let line = lines.get(key);
    if (!line) {
      const n = perLane.get(s.lane) ?? 0;
      perLane.set(s.lane, n + 1);
      line = { key, lane: s.lane, org: split ? s.org : null, name: split ? s.orgName : null, variant: n, rows: 0, track0: -1 };
      lines.set(key, line);
      rowsOf.set(line, []);
    }
    const rows = rowsOf.get(line)!;
    // Back-to-back: the end window of one and the start window of the next overlap or nearly touch,
    // so a job that ends in "2011" chains into one that starts in "2011" instead of merging and forking again.
    const close = (t: Placed<S>) =>
      (s.lo <= t.span.hi + o.chainGap && s.loHi >= t.span.hiLo - o.chainGap) || Math.abs(o.x(s.lo) - o.x(t.span.hi)) <= 10;
    const chain = rows.findIndex((t) => !t.next && !t.span.ongoing && close(t));
    if (chain >= 0) {
      const p: Placed<S> = { span: s, line, row: chain, track: -1, chainIn: true, prev: rows[chain], next: null };
      rows[chain].next = p;
      rows[chain] = p;
      placed.push(p);
      continue;
    }
    if (o.x(s.hi) - o.x(s.lo) < o.minPx) { dots.push(s); continue; }
    let row = rows.findIndex((t) => !t.span.ongoing && o.x(t.span.hi) + 6 <= o.x(s.lo));
    if (row < 0) row = rows.length;
    const p: Placed<S> = { span: s, line, row, track: -1, chainIn: false, prev: null, next: null };
    rows[row] = p;
    line.rows = Math.max(line.rows, rows.length);
    placed.push(p);
  }

  // Tracks: lane order, then first appearance. Lines with nothing in view are skipped.
  const till = (p: Placed<S>) => (p.next ? p.next.span.lo : p.span.hi);
  const shown = [...lines.values()]
    .filter((l) => placed.some((p) => p.line === l && o.visible(p.span.lo, till(p))))
    .sort((a, b) => o.laneRank(a.lane) - o.laneRank(b.lane) || a.variant - b.variant);
  let track = 0;
  const height = (l: Line) => Math.max(1, l.rows);
  // What is on each track so far, in pixels.
  const taken = new Map<number, [number, number][]>();
  const on = (l: Line) => placed.filter((p) => p.line === l).map((p) => ({ row: p.row, a: o.x(p.span.lo), b: o.x(till(p)) }));
  const clear = (l: Line, at: number) => on(l).every(({ row, a, b }) => !(taken.get(at + row) ?? []).some(([c, d]) => a < d + APART && b > c - APART));
  const empty = (at: number, n: number) => { for (let i = 0; i < n; i++) if (taken.has(at + i)) return false; return true; };
  const put = (l: Line, at: number) => {
    l.track0 = at;
    for (const { row, a, b } of on(l)) taken.set(at + row, [...(taken.get(at + row) ?? []), [a, b]]);
    track = Math.max(track, at + height(l));
  };
  if (o.keep?.size) {
    // Lines that shared a track in the last drawing may go on sharing it; one that is new gets a track to itself.
    for (const l of shown) { const at = o.keep.get(l.key); if (at !== undefined && clear(l, at)) put(l, at); }
    for (const l of shown) if (l.track0 < 0) { let at = 0; while (!empty(at, height(l))) at++; put(l, at); }
  } else for (const l of shown) put(l, track);
  if (o.beyond) {
    const { visible, most } = o.beyond, limit = Math.max(most, track);
    const more = [...lines.values()]
      .filter((l) => l.track0 < 0 && placed.some((p) => p.line === l && visible(p.span.lo, till(p))))
      .sort((a, b) => o.laneRank(a.lane) - o.laneRank(b.lane) || a.variant - b.variant);
    const kept = (l: Line) => { const at = o.keep?.get(l.key); return at !== undefined && at + height(l) <= limit && clear(l, at) ? at : -1; };
    for (const l of more) { const at = kept(l); if (at >= 0) put(l, at); }
    for (const l of more) for (let at = 0; l.track0 < 0 && at + height(l) <= limit; at++) if (clear(l, at)) put(l, at);
    shown.push(...more.filter((l) => l.track0 >= 0));
  }
  for (const p of placed) p.track = p.line.track0 < 0 ? -1 : p.line.track0 + p.row;
  // A branch on a line that is out of view has no track: draw nothing for it.
  return { placed: placed.filter((p) => p.track >= 0), dots, lines: shown, tracks: track };
}

/** The placed branch on this line that covers time `t`, if any. */
export function branchAt<S extends LaneSpan>(list: Placed<S>[], key: string, t: number): Placed<S> | null {
  for (const p of list) {
    if (p.line.key !== key) continue;
    const end = p.next ? p.next.span.lo : p.span.hi;
    if (t >= p.span.lo && t <= end) return p;
  }
  return null;
}
