// The graph is drawn once for a window of time, then slid and stretched under the finger, and only drawn again when the
// finger lifts or the drawing runs out. This is where it goes meanwhile, and
// what a tap on it hits. Pure, so it is tested on its own.
/** The dot nearest to a tap, within a finger's reach. */
export function nearestDot<D extends { cx: number; y: number }>(dots: readonly D[], x: number, y: number, reach = 20): D | null {
  let best: D | null = null, near = reach;
  for (const d of dots) { const away = Math.hypot(d.cx - x, d.y - y); if (away < near) { best = d; near = away; } }
  return best;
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
