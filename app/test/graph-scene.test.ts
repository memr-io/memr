import { test } from "node:test";
import assert from "node:assert/strict";
import { YEAR, buildScene, clampWindow, estimate, fitWindow, minImportanceForSpan, shortDate, startOf } from "../src/core/graph-scene.ts";

const ev = (id: string, start: string, more: Record<string, unknown> = {}) => ({
  id, parent_id: null, lane: "career", level: 2, importance: 7, title: id, summary: "", start, start_precision: start.length === 10 ? "day" : "year",
  end: null, end_precision: null, ongoing: false, ...more,
}) as never;
const now = new Date("2026-12-12T00:00:00").getTime();
const birth = startOf("1987-08-21");
const scene = (events: unknown[], W = 1000, H = 600, w0 = birth - YEAR, w1 = now + YEAR) =>
  buildScene({ events: events as never, birth, w0, w1, W, H, now, laneOrder: ["life", "career", "home"], measure: estimate });

test("a span forks off the trunk above it; a point is a dot on the trunk with a card", () => {
  const s = scene([ev("job", "2009-06-15", { end: "2014-02-28", end_precision: "day", title: "First job" }), ev("born", "1987-08-21", { lane: "life", importance: 9 })]);
  assert.equal(s.branches.length, 1);
  const b = s.branches[0];
  assert.equal(b.curves.length, 2, "a fork and a merge");
  assert.ok(b.label?.text.startsWith("First job"));
  assert.ok(s.dots.some((d) => d.e.id === "born" && d.y === s.trunkY && d.prominent));
  assert.deepEqual(s.cards.map((c) => c.e.id), ["born"]);
  assert.ok(s.trunkY > 30);
});

test("an ongoing span fades out at today and has no merge", () => {
  const s = scene([ev("band", "2001", { ongoing: true })]);
  assert.equal(s.branches[0].ongoing, true);
  assert.equal(s.branches[0].curves.length, 1);
  assert.ok(s.nowX !== null && s.fadeFrom < s.nowX);
});

test("zoomed out, only milestones get cards; a month or year date is a ring", () => {
  const s = scene([ev("small", "2010", { importance: 4 }), ev("big", "2012-05-01", { importance: 8 })]);
  assert.deepEqual(s.cards.map((c) => c.e.id), ["big"]);
  assert.equal(s.dots.find((d) => d.e.id === "small")?.fuzzy, true);
});

test("ticks are years zoomed out and months zoomed in", () => {
  assert.ok(scene([]).ticks.every((k) => /^\d{4}$/.test(k.label)));
  const close = scene([], 1000, 600, new Date("2020-01-01").getTime(), new Date("2020-07-01").getTime());
  assert.ok(close.ticks.some((k) => k.label === "Mar"));
});

test("the window stays between two months and 150 years, near the life; detail follows the zoom", () => {
  const [a, b] = clampWindow(now, now + 1000, birth, now);
  assert.ok(b - a >= 59 * 86_400_000);
  assert.equal(minImportanceForSpan(2 * YEAR), 1);
  assert.equal(minImportanceForSpan(40 * YEAR), 5);
  assert.equal(shortDate(ev("x", "2014-03", { end: "2014-06" })), "Mar 2014 – Jun");
  assert.equal(shortDate(ev("x", "2001", { ongoing: true })), "2001 – now");
});

test("Fit shows the whole life, or its recent end when an old event makes it longer than the widest window", () => {
  const [a, b] = fitWindow(birth, now, now);
  assert.ok(a < birth && a > birth - 3 * YEAR && b > now && b < now + 4 * YEAR, "the whole life, with a little room");
  for (const old of ["1200", "1700", "1850"]) {
    const [w0, w1] = fitWindow(startOf(old), now, now);
    assert.ok(w1 - w0 <= 150 * YEAR + 1, `${old}: no wider than the widest window`);
    assert.ok(w1 > now && w1 < now + 10 * YEAR, `${old}: today is in view, near the right edge`);
    const s = buildScene({ events: [ev("old", old), ev("born", "1987-08-21", { lane: "life", importance: 9 })] as never, birth: startOf(old), w0, w1, W: 1000, H: 600, now, laneOrder: ["life", "career"], measure: estimate });
    assert.ok(s.cards.some((c) => c.e.id === "born"), `${old}: a recent milestone has its card`);
  }
});

test("with today out of view, the life line still runs solid across the window", () => {
  const s = scene([], 1000, 600, new Date("2000-01-01").getTime(), new Date("2005-01-01").getTime());
  assert.equal(s.nowX, null);
  assert.ok(s.fadeFrom > 1000 && s.fadeTo > s.fadeFrom, `fades from ${s.fadeFrom} to ${s.fadeTo}, past the right edge`);
});

test("many lines take the room of the second row of cards, so none runs over the years", () => {
  const jobs = Array.from({ length: 16 }, (_, i) => ev(`job${i}`, "2005-01-01", { end: "2020-01-01", end_precision: "day", org: { id: `o${i}`, name: `Org ${i}` } }));
  const points = ["1990", "1991", "1992", "1993"].map((y) => ev(`p${y}`, `${y}-06-01`, { lane: "life", importance: 9 }));
  const s = scene([...jobs, ...points], 400, 480);
  const tops = s.branches.map((b) => Number(b.body.match(/^M\S+ (\S+)H/)![1]));
  assert.equal(tops.length, 16);
  assert.ok(Math.min(...tops) >= 45, `the top line is at ${Math.min(...tops)}`);
  assert.equal(new Set(s.cards.map((c) => c.top)).size, 1);
});
