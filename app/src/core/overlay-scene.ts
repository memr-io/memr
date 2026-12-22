// Where overlay lanes go on the timeline graph: one thin row each, under the person's own graph, with a mark per event (a dot
// for a day, a bar for a span). Pure (no drawing), so it is tested on its own and drawn by ui/LifeGraph.tsx.
// Straight from the DOM-free modules, as graph-scene.ts does.
import { bounds } from "../lib/dates.js";
import type { OverlayEvent, OverlayLane } from "../lib/host.js";

const DAY = 86_400_000;
export const OVERLAY_ROW = 22;
/** Room above the first row (the line that sets the overlays apart). */
export const OVERLAY_PAD = 8;
/** At most this many rows are drawn; the graph keeps the rest of the room. */
export const MAX_OVERLAY_ROWS = 6;

const ms = (iso: string) => new Date(`${iso}T00:00:00`).getTime();

export interface OverlayRow { id: string; label: string; color: string | null; y: number }
export interface OverlayMark { e: OverlayEvent; row: string; y: number; x0: number; x1: number; dot: boolean }
export interface OverlayScene { top: number; height: number; rows: OverlayRow[]; marks: OverlayMark[] }

/** The rows and marks for the shown lanes (in their order) in the window [w0, w1] drawn `W` wide, starting at `top`. */
export function overlayScene(o: { lanes: OverlayLane[]; events: OverlayEvent[]; w0: number; w1: number; W: number; top: number; now: number }): OverlayScene {
  const shown = o.lanes.filter((l) => l.added && l.shown)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.label.localeCompare(b.label))
    .slice(0, MAX_OVERLAY_ROWS);
  if (!shown.length) return { top: o.top, height: 0, rows: [], marks: [] };
  const x = (t: number) => ((t - o.w0) / (o.w1 - o.w0)) * o.W;
  const rows: OverlayRow[] = shown.map((l, i) => ({ id: l.id, label: l.group && l.group !== l.label ? `${l.label} · ${l.group}` : l.label, color: l.color ?? null, y: o.top + OVERLAY_PAD + i * OVERLAY_ROW + OVERLAY_ROW / 2 }));
  const rowOf = new Map(rows.map((r) => [r.id, r]));
  const marks: OverlayMark[] = [];
  for (const e of o.events) {
    const r = rowOf.get(e.overlay);
    if (!r || !e.start) continue;
    const lo = ms(bounds(e.start)[0]);
    const hi = e.end ? ms(bounds(e.end)[1]) + DAY : e.ongoing ? o.now : ms(bounds(e.start)[1]) + DAY;
    const [x0, x1] = [x(lo), x(Math.max(hi, lo))];
    if (x1 < -8 || x0 > o.W + 8) continue;
    marks.push({ e, row: r.id, y: r.y, x0, x1, dot: x1 - x0 < 6 });
  }
  // bigger events on top
  marks.sort((a, b) => a.e.importance - b.e.importance);
  return { top: o.top, height: OVERLAY_PAD + rows.length * OVERLAY_ROW, rows, marks };
}
