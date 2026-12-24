// The graph's lines and small dots, cut into upright strips for the phone app. A phone paints an svg as one picture, and one several
// screens wide holds up everything that moves while it is painted. A strip lies at a fixed place, and says the same as before when what
// is on it has not changed: then it is kept, so a graph drawn further along paints only the strips that are new.
// Pure (colors are given to it), so it is tested on its own.
import { AXIS_H, type Scene } from "./graph-scene";
import type { OverlayScene } from "./overlay-scene";

/** One path. `fade`: it fades out at today. `id`: a press on it opens this event. */
export interface Stroke { d: string; stroke: string; w: number; op?: number; dash?: string; round?: boolean; fill?: string; fade?: boolean; id?: string }
export interface Tile { x: number; w: number; strokes: Stroke[]; fade: { x1: number; x2: number } | null; key: string }

export interface TileLook {
  trunk: string; grid: string; axis: string; accent: string; page: string; muted: string;
  lane(key: string, variant?: number): string;
  minor(lane: string): boolean;
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const OVER = 12; // a line runs on past the edges of its strip, so that none shows where two meet

/** `shift`: where the drawing is laid, in whole pixels, so the same moment always falls on the same place. `from`, `to`: how far it
 *  reaches, before that. `w`: the width of a strip. */
export function graphTiles(o: { scene: Scene; over: OverlayScene | null; H: number; shift: number; from: number; to: number; w: number; look: TileLook }): Tile[] {
  const { scene, over, H, shift, w, look } = o;
  const x = (v: number) => r1(v + shift);
  const tiles = new Map<number, Stroke[]>();
  const first = Math.floor((o.from + shift) / w), last = Math.ceil((o.to + shift) / w) - 1;
  for (let i = first; i <= last; i++) tiles.set(i, []);
  /** Puts a stroke on every strip that [a, b] touches. */
  const put = (a: number, b: number, make: (l: number, r: number) => Stroke | null) => {
    for (let i = Math.max(first, Math.floor((a - OVER) / w)); i <= Math.min(last, Math.floor((b + OVER) / w)); i++) {
      const s = make(i * w - OVER, (i + 1) * w + OVER);
      if (s) tiles.get(i)!.push(s);
    }
  };
  /** A level line, cut to the strip. Its dashes keep step from strip to strip. */
  const level = (a: number, b: number, y: number, s: Omit<Stroke, "d">) => put(a, b, (l, r) => {
    const period = s.dash ? s.dash.split(" ").reduce((n, v) => n + Number(v), 0) : 0;
    const start = a >= l ? a : period ? a + Math.floor((l - a) / period) * period : l;
    const end = Math.min(b, r);
    return end >= start ? { d: `M${r1(start)} ${y}H${r1(end)}`, ...s } : null;
  });
  const upright = (at: number, y0: number, y1: number, s: Omit<Stroke, "d">) => put(at, at, () => ({ d: `M${at} ${y0}V${y1}`, ...s }));

  for (const k of scene.ticks) if (k.major) upright(x(k.x), AXIS_H - 6, H, { stroke: look.grid, w: 1 });
  if (scene.nowX !== null) upright(x(scene.nowX), AXIS_H, H, { stroke: look.accent, w: 1, dash: "3 3" });
  level(x(scene.trunk.x0), x(scene.trunk.x1), scene.trunkY, { stroke: look.trunk, w: 3, round: true, fade: true });
  for (const b of scene.branches) {
    const minor = look.minor(b.e.lane), stroke = look.lane(b.e.lane, b.variant), id = b.e.id;
    const s = { stroke, w: minor ? 1.5 : b.e.importance >= 8 ? 3 : 2.25, op: minor ? 0.6 : 1, dash: b.planned ? "5 4" : undefined };
    const touch = { stroke: "transparent", w: 14, id };
    for (const c of b.curves) {
      const n = c.match(/-?\d+(?:\.\d+)?/g)!.map(Number).map((v, i) => (i % 2 ? v : x(v)));
      const d = `M${n[0]} ${n[1]}C${n.slice(2).join(" ")}`;
      put(Math.min(n[0], n[6]), Math.max(n[0], n[6]), () => ({ d, ...s }));
      put(Math.min(n[0], n[6]), Math.max(n[0], n[6]), () => ({ d, ...touch }));
    }
    const levels = (d: string) => [...d.matchAll(/M(-?[\d.]+) (-?[\d.]+)H(-?[\d.]+)/g)].map((m) => [x(Number(m[1])), Number(m[2]), x(Number(m[3]))]);
    for (const [a, y, z] of levels(b.body)) { level(a, z, y, { ...s, round: true, fade: b.ongoing }); level(a, z, y, touch); }
    for (const [a, y, z] of levels(b.gaps)) { level(a, z, y, { ...s, op: s.op * 0.8, dash: "1 4", round: true }); level(a, z, y, touch); }
  }
  for (const k of scene.cards) upright(x(k.leader.x), k.leader.y1, k.leader.y2, { stroke: look.axis, w: 1 });
  // the small dots of a lane on a strip are one path
  const quiet = new Map<string, Stroke>();
  const ring = (cx: number, cy: number, r: number) => `M${r1(cx - r)} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
  for (const d of [...scene.dots].sort((p, q) => p.cx - q.cx || p.y - q.y)) {
    const cx = x(d.cx), color = look.lane(d.e.lane);
    if (d.band) level(x(d.band.x) + 5, x(d.band.x + d.band.w) - 5, d.y, { stroke: color, w: 10, op: 0.18, round: true });
    if (d.prominent) { put(cx, cx, () => ({ d: `M${cx} ${d.y}h0.01`, stroke: "transparent", w: 2 * (d.r + 6), round: true, id: d.e.id })); continue; }
    if (d.planned) { put(cx, cx, () => ({ d: ring(cx, d.y, d.fuzzy ? d.r - 1 : d.r), stroke: color, w: d.fuzzy ? 2 : 1, op: 0.55, fill: d.fuzzy ? look.page : color, dash: "2 2" })); continue; }
    const i0 = Math.floor((cx - OVER) / w), i1 = Math.floor((cx + OVER) / w);
    for (let i = i0; i <= i1; i++) {
      if (!tiles.has(i)) continue;
      const key = `${i} ${d.e.lane} ${d.fuzzy}`;
      let q = quiet.get(key);
      if (!q) { q = { d: "", stroke: color, w: d.fuzzy ? 2 : 7, op: 0.55, round: true, ...(d.fuzzy ? { fill: look.page } : {}) }; quiet.set(key, q); }
      q.d += d.fuzzy ? ring(cx, d.y, d.r - 1) : `M${cx} ${d.y}h0.01`;
    }
  }
  for (const key of [...quiet.keys()].sort()) tiles.get(Number(key.split(" ")[0]))!.push(quiet.get(key)!);
  for (const r of over?.rows ?? []) {
    const stroke = r.color ?? look.muted;
    level(first * w, (last + 1) * w, r.y, { stroke, w: 1, op: 0.3 });
    const ticks = new Map<number, string>();
    for (const m of over!.marks) {
      if (m.row !== r.id) continue;
      if (!m.dot) { level(x(m.x0), x(m.x1), m.y, { stroke, w: 6, op: 0.35 }); continue; }
      const cx = x((m.x0 + m.x1) / 2), i = Math.floor(cx / w);
      if (tiles.has(i)) ticks.set(i, `${ticks.get(i) ?? ""}M${cx} ${m.y - 4}v8`);
    }
    for (const [i, d] of ticks) tiles.get(i)!.push({ d, stroke, w: 1.5, op: 0.4 });
  }

  const x1 = Math.round(scene.fadeFrom + shift), x2 = Math.round(scene.fadeTo + shift);
  return [...tiles].map(([i, strokes]) => {
    const fade = (i + 1) * w + OVER > x1 && strokes.some((s) => s.fade) ? { x1, x2 } : null;
    const list = fade ? strokes : strokes.map(({ fade: _, ...s }) => s);
    return { x: i * w, w, strokes: list, fade, key: JSON.stringify([i, H, fade, list]) };
  });
}
