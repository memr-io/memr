// The graph is drawn once for a window of time, then slid and stretched under the finger, and only drawn again when the
// finger lifts or the drawing runs out. This is where it goes meanwhile, and
// what a tap on it hits. Pure, so it is tested on its own.
/** The dot nearest to a tap, within a finger's reach. */
export function nearestDot<D extends { cx: number; y: number }>(dots: readonly D[], x: number, y: number, reach = 20): D | null {
  let best: D | null = null, near = reach;
  for (const d of dots) { const away = Math.hypot(d.cx - x, d.y - y); if (away < near) { best = d; near = away; } }
  return best;
}

/** Where a finger was (`x`, pixels) at a time (`t`, ms). */
export interface Moved { t: number; x: number }
/** How fast a finger was going as it lifted at `now`, in pixels per ms: over its last tenth of a second, so one uneven step does
 *  not decide it. 0 when it had stopped first, or was only creeping. */
export function flingSpeed(moves: readonly Moved[], now: number): number {
  const late = moves.filter((m) => now - m.t <= 100);
  const first = late[0], last = late[late.length - 1];
  if (!first || last.t <= first.t || now - last.t > 60) return 0;
  const v = (last.x - first.x) / (last.t - first.t);
  return Math.abs(v) < 0.1 ? 0 : Math.max(-8, Math.min(8, v));
}

export type Win = [number, number];
/** `scale` about the middle of the box, then `shift` pixels to the right. */
export interface Slide { shift: number; scale: number }

/** How to move a drawing made for `drawn`, `W` pixels wide, so that it shows `live`. */
export function slideTo(drawn: Win, live: Win, W: number): Slide {
  const span = live[1] - live[0];
  const scale = (drawn[1] - drawn[0]) / span;
  return { scale, shift: ((drawn[0] - live[0]) / span) * W - W / 2 + (scale * W) / 2 };
}

/** Whether it is time to draw again: an edge of the drawing (which reaches `pad` pixels past the box) is close, or it is
 *  stretched enough to look wrong. */
export function needsDrawing(s: Slide, W: number, pad: number): boolean {
  if (s.scale > 1.35 || s.scale < 0.75) return true;
  const half = (W / 2 + pad) * s.scale; // from the drawing's middle to its edge
  const spare = half - W / 2 - Math.abs(s.shift);
  return spare < pad * 0.25;
}
