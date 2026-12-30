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
/** The hardest swipe crosses the graph's width in this many ms. It then goes 1 / (1 - DECELERATION) / TOP_SPEED = 4.5 widths, just inside
 *  what a phone draws around a resting graph (REACH in LifeGraph), so a swipe from rest needs no drawing on its way. */
export const TOP_SPEED = 110;
/** Where a finger was (`x`, pixels) at a time (`t`, ms). */
export interface Moved { t: number; x: number }
/** How fast a finger was going as it lifted at `now`, in pixels per ms: over its last tenth of a second, so one uneven step does
 *  not decide it. 0 when it had stopped first, or was only creeping; and no faster than the width `W` in TOP_SPEED ms. */
export function flingSpeed(moves: readonly Moved[], now: number, W: number): number {
  const late = moves.filter((m) => now - m.t <= 100);
  const first = late[0], last = late[late.length - 1];
  if (!first || last.t <= first.t || now - last.t > 60) return 0;
  const v = (last.x - first.x) / (last.t - first.t);
  return Math.abs(v) < 0.1 ? 0 : Math.max(-W / TOP_SPEED, Math.min(W / TOP_SPEED, v));
}

/** A glide let go at `velocity` (pixels per ms) that has `room` pixels to go: how far, for how long, and along what curve. It slows at the
 *  rate above and stops once it only creeps; with less room than it wants it slows sooner, from the same speed. */
export function glideCurve(velocity: number, room: number): { distance: number; duration: number; easing(t: number): number } {
  const wants = velocity / (1 - DECELERATION);
  const way = Math.abs(room) < Math.abs(wants) ? room : wants;
  if (Math.abs(way) < 1 || way * velocity <= 0) return { distance: 0, duration: 0, easing: (t) => t };
  const rate = velocity / way; // per ms
  const duration = Math.max(1, Math.log(Math.abs(velocity) / 0.01) / rate);
  const all = 1 - Math.exp(-rate * duration);
  return { distance: way * all, duration, easing: (t) => (1 - Math.exp(-rate * duration * t)) / all };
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

/** How many pixels of its own a drawing made for `drawn` lies from `base`. */
export const stepsFrom = (base: Win, drawn: Win, W: number) => ((drawn[0] - base[0]) / (drawn[1] - drawn[0])) * W;
/** `w`, moved by under half a pixel to lie a whole number of pixels from `base`: what two such drawings share is then the same to the
 *  pixel, and need not be painted again. */
export function onGrid(w: Win, base: Win, W: number): Win {
  const px = (w[1] - w[0]) / W, off = (Math.round(stepsFrom(base, w, W)) - stepsFrom(base, w, W)) * px;
  return [w[0] + off, w[1] + off];
}

/** Whether it is time to draw again: an edge of the drawing (which reaches `pad` pixels past the box) is close, or it is
 *  stretched enough to look wrong. */
export function needsDrawing(s: Slide, W: number, pad: number): boolean {
  if (s.scale > 1.35 || s.scale < 0.75) return true;
  const half = (W / 2 + pad) * s.scale; // from the drawing's middle to its edge
  const spare = half - W / 2 - Math.abs(s.shift);
  return spare < pad * 0.25;
}

/** Whether two windows are the same to well under a pixel. A window comes back from the screen that keeps it a hair different: its limits
 *  move with the clock. */
export const sameWin = (a: Win, b: Win) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) < (a[1] - a[0]) * 1e-4;
