import { test } from "node:test";
import assert from "node:assert/strict";
import { YEAR, buildScene, clampWindow, estimate, minImportanceForSpan, shortDate, startOf } from "../src/core/graph-scene.ts";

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
