import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays, byYear, feedOrder, kindOfId } from "../src/core/feed.ts";

const ev = (id: string, start: string | null) => ({ id, start }) as never;

test("events group by the year they start, keeping order and dropping undated ones", () => {
  const g = byYear([ev("a", "2026-05-01"), ev("b", "2026"), ev("c", null), ev("d", "2014-03")]);
  assert.deepEqual(g.map((x) => [x.year, x.events.map((e: { id: string }) => e.id)]), [["2026", ["a", "b"]], ["2014", ["d"]]]);
});

test("ids say what they are", () => {
  assert.equal(kindOfId("todo:x"), "todo");
  assert.equal(kindOfId("project:a"), "project");
  assert.equal(kindOfId("ev:born"), "event");
  assert.equal(kindOfId("3f2a"), "event");
});

test("adding days crosses months and years", () => {
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2026-02-28", 1), "2026-03-01");
});

test("what is coming up runs the same way as the years under it", () => {
  const feed = { past: ["2014", "2026"], upcoming: ["2027-01", "2027-06"] };
  assert.deepEqual(feedOrder(feed, false), { past: ["2026", "2014"], upcoming: ["2027-06", "2027-01"] }, "newest first: from the furthest ahead down");
  assert.deepEqual(feedOrder(feed, true), feed);
});
