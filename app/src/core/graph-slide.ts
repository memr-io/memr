// The graph is drawn once for a window of time, then slid and stretched under the finger, and only drawn again when the
// finger lifts or the drawing runs out. This is where it goes meanwhile, and
// what a tap on it hits. Pure, so it is tested on its own.
/** The dot nearest to a tap, within a finger's reach. */
export function nearestDot<D extends { cx: number; y: number }>(dots: readonly D[], x: number, y: number, reach = 20): D | null {
  let best: D | null = null, near = reach;
  for (const d of dots) { const away = Math.hypot(d.cx - x, d.y - y); if (away < near) { best = d; near = away; } }
  return best;
}

/** How a glide slows, per ms: the rate of React Native's scroll views. */
export const DECELERATION = 0.998;
/** Where a finger was (`x`, pixels) at a time (`t`, ms). */
export interface Moved { t: number; x: number }
/** How fast a finger was going as it lifted at `now`, in pixels per ms: over its last tenth of a second, so one uneven step does
 *  not decide it. 0 when it had stopped first, or was only creeping; and no faster than the width `W` in 140 ms, about what the next
 *  drawing can keep up with. */
export function flingSpeed(moves: readonly Moved[], now: number, W: number): number {
  const late = moves.filter((m) => now - m.t <= 100);
  const first = late[0], last = late[late.length - 1];
  if (!first || last.t <= first.t || now - last.t > 60) return 0;
  const v = (last.x - first.x) / (last.t - first.t);
  return Math.abs(v) < 0.1 ? 0 : Math.max(-W / 140, Math.min(W / 140, v));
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

/** During a glide with `left` pixels to go (to the right when positive): how far along it the next drawing is to be made, or 0 while the
 *  one on screen will do. It is asked for early, as the glide goes on while it is made, and made ahead, so that it lasts; but still
 *  reaching back to what is on screen now, in case it is ready at once. */
export function glideAhead(s: Slide, W: number, pad: number, left: number): number {
  const way = Math.sign(left), far = Math.abs(left);
  const spare = (W / 2 + pad) * s.scale - W / 2 - way * s.shift; // drawing left on the side that comes into view
  const speed = far * (1 - DECELERATION);
  if (spare >= Math.min(far, speed * 250 + pad * 0.25)) return 0;
  return way * Math.min(far, pad * 0.9);
}

/** Whether two windows are the same to well under a pixel. A window comes back from the screen that keeps it a hair different: its limits
 *  move with the clock. */
export const sameWin = (a: Win, b: Win) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) < (a[1] - a[0]) * 1e-4;
