import { test } from "node:test";
import assert from "node:assert/strict";
import { DECELERATION, TOP_SPEED, glideCurve, flingSpeed, nearestDot, sameWin, needsDrawing, slideTo, type Win } from "../src/core/graph-slide.ts";
import { buildScene, estimate } from "../src/core/graph-scene.ts";

const W = 400;
/** Where a moment is on screen: placed in the drawing, then moved with it. */
const seen = (t: number, drawn: Win, live: Win) => {
  const s = slideTo(drawn, live, W);
  const x = ((t - drawn[0]) / (drawn[1] - drawn[0])) * W;
  return W / 2 + s.scale * (x - W / 2) + s.shift;
};

test("a slid drawing shows each moment where a fresh one would", () => {
  for (const live of [[0, 100], [20, 120], [-30, 70], [25, 75], [-20, 160]] as Win[])
    for (const t of [0, 37, 100]) assert.ok(Math.abs(seen(t, [0, 100], live) - ((t - live[0]) / (live[1] - live[0])) * W) < 1e-6, `${live} ${t}`);
});

test("a swipe has the speed it ended with; one held still first, or a creep, has none", () => {
  const at = (v: number) => Array.from({ length: 20 }, (_, i) => ({ t: i * 10, x: i * 10 * v }));
  assert.ok(Math.abs(flingSpeed(at(1.5), 195, W) - 1.5) < 1e-9);
  assert.ok(Math.abs(flingSpeed(at(-2), 195, W) + 2) < 1e-9);
  assert.equal(flingSpeed(at(1.5), 300, W), 0, "held before lifting");
  assert.equal(flingSpeed(at(0.05), 195, W), 0);
  assert.equal(flingSpeed(at(50), 195, W), W / TOP_SPEED, "never faster than it can be drawn");
  assert.ok(1 / (1 - DECELERATION) / TOP_SPEED < 4.6, "the hardest swipe stays inside what a phone draws around the graph");
  assert.equal(flingSpeed([], 0, W), 0);
  assert.equal(flingSpeed([{ t: 5, x: 9 }], 6, W), 0);
});

test("it is drawn again near its edge or when stretched, and not before", () => {
  const at = (live: Win) => needsDrawing(slideTo([0, 100], live, W), W, 200);
  assert.equal(at([0, 100]), false);
  assert.equal(at([30, 130]), false);
  assert.equal(at([45, 145]), true);
  assert.equal(at([-45, 55]), true);
  assert.equal(at([30, 70]), true, "2.5 times as wide");
  assert.equal(at([-40, 140]), true, "zoomed out past the edges");
});

test("room past the edges adds what lies there and leaves what is on screen alone", () => {
  const ev = (id: string, start: string) => ({ id, parent_id: null, lane: "life", level: 2, importance: 8, title: id, summary: "", start, start_precision: "day", end: null, end_precision: null, ongoing: false });
  const t = (iso: string) => new Date(`${iso}T00:00:00`).getTime();
  const o = { events: [ev("in", "2015-06-01"), ev("edge", "2019-12-01"), ev("out", "2023-01-01"), ev("far", "2040-01-01")] as never, birth: t("1987-08-21"),
    w0: t("2010-01-01"), w1: t("2020-01-01"), W: 800, H: 600, now: t("2026-12-12"), laneOrder: ["life"], measure: estimate };
  const plain = buildScene(o), wide = buildScene({ ...o, pad: 400 });
  const cards = (s: typeof plain, ids: string[]) => s.cards.filter((c) => ids.includes(c.e.id));
  assert.deepEqual(cards(wide, ["in", "edge"]), plain.cards);
  assert.deepEqual(wide.dots.map((d) => d.e.id).sort(), ["edge", "in", "out"]);
  assert.equal(wide.trunkY, plain.trunkY);
  assert.ok(wide.ticks.length > plain.ticks.length);
});

test("a tap opens the nearest dot within reach", () => {
  const dots = [{ cx: 10, y: 50 }, { cx: 24, y: 50 }, { cx: 200, y: 50 }];
  assert.equal(nearestDot(dots, 19, 54), dots[1]);
  assert.equal(nearestDot(dots, 100, 50), null);
});

test("lines past the edges never crowd those on screen", () => {
  const job = (i: number, start: string, end: string) => ({ id: `j${i}`, parent_id: null, lane: "career", org: { id: `o${i}`, name: `Org ${i}` }, level: 2, importance: 7, title: `Job ${i}`, summary: "", start, start_precision: "day", end, end_precision: "day", ongoing: false });
  const t = (iso: string) => new Date(`${iso}T00:00:00`).getTime();
  const events = [job(0, "2012-01-01", "2016-01-01"), ...Array.from({ length: 30 }, (_, i) => job(i + 1, "2022-01-01", "2024-01-01"))];
  const o = { events: events as never, birth: t("1987-08-21"), w0: t("2010-01-01"), w1: t("2020-01-01"), W: 800, H: 600, now: t("2026-12-12"), laneOrder: ["career"], measure: estimate };
  const wide = buildScene({ ...o, pad: 400 }), plain = buildScene(o);
  assert.deepEqual(wide.branches.filter((b) => b.e.id === "j0"), plain.branches);
  assert.equal(wide.trunkY, plain.trunkY);
  const roomy = buildScene({ ...o, events: events.slice(0, 3) as never, pad: 400 });
  assert.equal(roomy.branches.length, 3, "a few of them are drawn, ready to slide in");
});

test("windows a hair apart are the same", () => {
  assert.equal(sameWin([1e12, 2e12], [1e12 + 5, 2e12 + 5]), true);
  assert.equal(sameWin([0, 100], [1, 101]), false);
});

test("a glide follows the curve of a scroll view, and stops at the end of the timeline without a jolt", () => {
  const g = glideCurve(2.9, 1e6);
  for (const ms of [16, 100, 500, 1500]) {
    const scroll = (2.9 / (1 - DECELERATION)) * (1 - Math.exp(-(1 - DECELERATION) * ms));
    assert.ok(Math.abs(g.distance * g.easing(ms / g.duration) - scroll) < 1, `${ms} ms`);
  }
  assert.ok(Math.abs(g.easing(1) - 1) < 1e-9);
  const short = glideCurve(-2.9, -300);
  assert.ok(short.distance < -290 && short.distance >= -300, "no further than there is room");
  assert.ok(Math.abs((short.distance * short.easing(1 / short.duration)) / -2.9 - 1) < 0.02, "but as fast at first");
  assert.equal(glideCurve(2, 0).duration, 0, "at the end already");
});
