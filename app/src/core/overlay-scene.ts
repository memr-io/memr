// Where overlay lanes go on the timeline graph: one row each, under the person's own graph. The most important events that fit
// are named; the rest are ticks (a bar for a span), so a row of hundreds still reads. Pure (no drawing), so it is tested on its own and drawn by ui/LifeGraph.tsx.
// Straight from the DOM-free modules, as graph-scene.ts does.
import { bounds } from "../lib/dates.js";
import { plain } from "../lib/plain.js";
import { fit, type Measure } from "./graph-scene.js";
import type { OverlayEvent, OverlayLane } from "../lib/host.js";

const DAY = 86_400_000;
/** A row with names above its marks, and one without, when there are too many rows for that. */
export const OVERLAY_ROW = 38;
export const OVERLAY_ROW_THIN = 22;
const NAMED_ROWS = 3;
export const overlayRowHeight = (rows: number) => (rows <= NAMED_ROWS ? OVERLAY_ROW : OVERLAY_ROW_THIN);
const NAME_SIZE = 11;
const NAME_MAX = 150;
/** Room above the first row (the line that sets the overlays apart). */
export const OVERLAY_PAD = 8;
/** At most this many rows are drawn; the graph keeps the rest of the room. */
export const MAX_OVERLAY_ROWS = 6;

const ms = (iso: string) => new Date(`${iso}T00:00:00`).getTime();

export interface OverlayRow { id: string; label: string; color: string | null; top: number; y: number; labelW: number }
export interface OverlayMark { e: OverlayEvent; row: string; y: number; x0: number; x1: number; dot: boolean; name: { x: number; text: string } | null }
export interface OverlayScene { top: number; height: number; rowH: number; rows: OverlayRow[]; marks: OverlayMark[] }

/** The rows and marks for the shown lanes (in their order) in the window [w0, w1] drawn `W` wide, starting at `top`. */
export function overlayScene(o: { lanes: OverlayLane[]; events: OverlayEvent[]; w0: number; w1: number; W: number; top: number; now: number; measure: Measure; pad?: number }): OverlayScene {
  const shown = o.lanes.filter((l) => l.added && l.shown)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.label.localeCompare(b.label))
    .slice(0, MAX_OVERLAY_ROWS);
  if (!shown.length) return { top: o.top, height: 0, rowH: 0, rows: [], marks: [] };
  const x = (t: number) => ((t - o.w0) / (o.w1 - o.w0)) * o.W;
  const pad = o.pad ?? 0;
  const rowH = overlayRowHeight(shown.length), named = rowH === OVERLAY_ROW;
  const rows: OverlayRow[] = shown.map((l, i) => {
    const top = o.top + OVERLAY_PAD + i * rowH;
    const label = l.group && l.group !== l.label ? `${l.label} · ${l.group}` : l.label;
    return { id: l.id, label, color: l.color ?? null, top, y: top + rowH - 11, labelW: Math.ceil(o.measure(label, NAME_SIZE, 600)) };
  });
  const rowOf = new Map(rows.map((r) => [r.id, r]));
  const marks: OverlayMark[] = [];
  for (const e of o.events) {
    const r = rowOf.get(e.overlay);
    if (!r || !e.start) continue;
    const lo = ms(bounds(e.start)[0]);
    const hi = e.end ? ms(bounds(e.end)[1]) + DAY : e.ongoing ? o.now : ms(bounds(e.start)[1]) + DAY;
    const [x0, x1] = [x(lo), x(Math.max(hi, lo))];
    if (x1 < -8 - pad || x0 > o.W + 8 + pad) continue;
    marks.push({ e, row: r.id, y: r.y, x0, x1, dot: x1 - x0 < 6, name: null });
  }
  if (named) for (const r of rows) nameMarks(marks.filter((m) => m.row === r.id), r.labelW + 18, o.W, pad, o.measure);
  // bigger events on top
  marks.sort((a, b) => a.e.importance - b.e.importance);
  return { top: o.top, height: OVERLAY_PAD + rows.length * rowH, rowH, rows, marks };
}

export const centerOf = (m: OverlayMark) => (m.x0 + m.x1) / 2;

/** Names the most important marks of a row that fit side by side: those on screen first (clear of the row's own label, which
 *  ends at `from`), then those past its edges. */
function nameMarks(marks: OverlayMark[], from: number, W: number, pad: number, measure: Measure) {
  const taken: [number, number][] = [];
  const inView = (m: OverlayMark) => m.x1 >= from && m.x0 <= W - 4;
  const order = [...marks].sort((a, b) => Number(inView(b)) - Number(inView(a)) || b.e.importance - a.e.importance || a.x0 - b.x0);
  for (const m of order) {
    const seen = inView(m);
    if (!seen && m.x1 >= 0 && m.x0 <= W) continue; // under the row's own label
    const [left, right] = seen ? [from, W - 4] : m.x1 < 0 ? [-pad, 0] : [W, W + pad];
    const text = fit(measure, plain(m.e.title), NAME_MAX, NAME_SIZE, 500);
    const w = measure(text, NAME_SIZE, 500);
    const at = Math.max(left, Math.min(Math.max(m.x0, left) - 3, right - w));
    if (!text || at + w > right + 1 || taken.some(([a, b]) => at < b + 12 && at + w > a - 12)) continue;
    taken.push([at, at + w]);
    m.name = { x: at, text };
  }
}

/** The mark of a row nearest to `x`, within `reach` pixels: the more important one when two are about as near. */
export function nearestMark(marks: OverlayMark[], row: string, x: number, reach = 28): OverlayMark | null {
  let best: OverlayMark | null = null, score = Infinity;
  for (const m of marks) {
    if (m.row !== row) continue;
    // on its name counts as on it; a span is less exact than a day that lies in it
    const onName = m.name && x >= m.name.x && x <= m.name.x + 40 ? 0 : Infinity;
    const away = Math.min(m.dot ? Math.abs(centerOf(m) - x) : x >= m.x0 && x <= m.x1 ? 5 : Math.min(Math.abs(m.x0 - x), Math.abs(m.x1 - x)), onName);
    if (away > reach) continue;
    const s = away - m.e.importance * 0.5 - (m.name ? 2 : 0);
    if (s < score) { best = m; score = s; }
  }
  return best;
}
