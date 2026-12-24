import { test } from "node:test";
import assert from "node:assert/strict";
import { buildScene, estimate } from "../src/core/graph-scene.ts";
import { onGrid, stepsFrom, type Win } from "../src/core/graph-slide.ts";
import { graphTiles } from "../src/core/graph-tiles.ts";

const W = 390, H = 600, t = (iso: string) => new Date(`${iso}T00:00:00`).getTime();
const job = (i: number, start: string, end: string | null) => ({ id: `j${i}`, parent_id: null, lane: "career", org: { id: `o${i}`, name: `Org ${i}` }, level: 2, importance: 7, title: `Job ${i}`, summary: "", start, start_precision: "day", end, end_precision: end && "day", ongoing: !end });
const day = (i: number, start: string) => ({ id: `d${i}`, parent_id: null, lane: "life", level: 2, importance: 4, title: `Day ${i}`, summary: "", start, start_precision: "day", end: null, end_precision: null, ongoing: false });
const events = [job(1, "2008-03-01", "2012-06-01"), job(2, "2012-08-01", "2017-01-01"), job(3, "2017-03-01", null), ...Array.from({ length: 40 }, (_, i) => day(i, `${2005 + (i >> 1)}-0${1 + (i % 9)}-11`))];
const look = { trunk: "#111111", grid: "#222222", axis: "#333333", accent: "#444444", page: "#ffffff", muted: "#555555", lane: (k: string) => (k === "life" ? "#00aa00" : "#aa0000"), minor: () => false };
const base: Win = [t("2010-01-01"), t("2015-01-01")];
const draw = (w: Win, prev?: Parameters<typeof buildScene>[0]["prev"]) => {
  const scene = buildScene({ events: events as never, birth: t("1987-08-21"), w0: w[0], w1: w[1], W, H, now: t("2026-12-12"), laneOrder: ["life", "career"], measure: estimate, pad: W, prev });
  return { scene, w0: w[0], w1: w[1], tiles: graphTiles({ scene, over: null, H, shift: Math.round(stepsFrom(base, w, W)), from: -W, to: 2 * W, w: W / 2, look }) };
};

test("a window on the grid moves by under half a pixel, to a whole number of them", () => {
  const w: Win = [base[0] + 1.234e10, base[1] + 1.234e10], g = onGrid(w, base, W);
  const steps = stepsFrom(base, g, W);
  assert.ok(Math.abs(steps - Math.round(steps)) < 1e-6);
  assert.ok(Math.abs(stepsFrom(base, w, W) - steps) <= 0.5);
  assert.ok(Math.abs(g[1] - g[0] - (w[1] - w[0])) < 1);
});

test("a graph drawn further along keeps the strips it shares with the last", () => {
  const a = draw(base), span = base[1] - base[0];
  const b = draw(onGrid([base[0] + span * 0.9, base[1] + span * 0.9], base, W), a);
  const was = new Map(a.tiles.map((s) => [s.x, s.key]));
  // the outermost strips of a drawing are cut off where it ends
  const shared = b.tiles.filter((s) => was.has(s.x)).slice(1, -1);
  assert.ok(shared.length >= 2);
  assert.deepEqual(shared.filter((s) => was.get(s.x) !== s.key).map((s) => s.x), []);
});

test("the strips cover the drawing, and every line and dot is on them", () => {
  const { scene, tiles } = draw(base);
  assert.ok(tiles[0].x <= -W && tiles[tiles.length - 1].x + W / 2 >= 2 * W);
  const all = tiles.flatMap((s) => s.strokes);
  for (const b of scene.branches) assert.ok(all.some((s) => s.id === b.e.id), b.e.title);
  for (const d of scene.dots.filter((x) => !x.prominent && !x.fuzzy)) assert.ok(all.some((s) => s.d.includes(`M${Math.round(d.cx * 10) / 10} ${d.y}h`)), d.e.title);
});

test("only strips that reach the fade at today are painted with it", () => {
  const { tiles } = draw([t("2023-01-01"), t("2028-01-01")]);
  const lit = tiles.filter((s) => s.fade);
  assert.ok(lit.length > 0 && lit.length < tiles.length);
  assert.ok(tiles.filter((s) => !s.fade).every((s) => s.strokes.every((k) => !k.fade)));
});
