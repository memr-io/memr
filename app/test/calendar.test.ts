import { test } from "node:test";
import assert from "node:assert/strict";
import { continues, monthGrid, parseMonth, placeMonth, shiftMonth } from "../src/core/calendar.ts";

const ev = (id: string, start: string | null, more: Record<string, unknown> = {}) =>
  ({ id, start, start_precision: start?.length === 10 ? "day" : start?.length === 7 ? "month" : "year", end: null, ongoing: false, ...more }) as never;
const ids = (xs: { e: { id: string }; part: string }[]) => xs.map((x) => `${x.e.id}:${x.part}`);

test("a month address is read, and a bad one falls back to today's month", () => {
  assert.equal(parseMonth("2026-03", "2026-12-14"), "2026-03");
  assert.equal(parseMonth("2026-13", "2026-12-14"), "2026-12");
  assert.equal(parseMonth(undefined, "2026-12-14"), "2026-12");
  assert.equal(parseMonth("junk", "2026-12-14"), "2026-12");
});

test("months shift across years both ways", () => {
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
  assert.equal(shiftMonth("2026-05", -17), "2024-12");
});

test("the grid is whole weeks from Sunday, padded with the months either side", () => {
  const g = monthGrid("2026-12"); // 1 Dec 2026 is a Tuesday
  assert.equal(g.length, 5);
  assert.deepEqual(g[0], ["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"]);
  assert.equal(g[4][6], "2027-01-02");
  assert.ok(g.every((w) => w.length === 7));
  assert.equal(monthGrid("2026-02").length, 4); // 1 Feb 2026 is a Sunday, 28 days
  assert.equal(monthGrid("2026-12", 1)[0][0], "2026-11-30"); // weeks from Monday
  assert.equal(monthGrid("2026-08").length, 6);
});

test("events go on the days they cover; month-only ones are listed for the month", () => {
  const g = monthGrid("2026-12");
  const m = placeMonth([
    ev("party", "2026-12-14"),
    ev("trip", "2026-12-30", { end: "2027-01-03" }),
    ev("job", "2020-01-06", { end: "2026-12-04" }), // long: only its ends show
    ev("course", "2026-12-08", { ongoing: true }),
    ev("winter", "2026-12"),
    ev("other-month", "2026-11"),
    ev("year", "2026"),
    ev("undated", null),
  ], g, "2026-12");
  assert.deepEqual(ids(m.days["2026-12-14"]), ["party:one"]);
  assert.deepEqual(ids(m.days["2026-12-30"]), ["trip:start"]);
  assert.deepEqual(ids(m.days["2026-12-31"]), ["trip:middle"]);
  assert.deepEqual(ids(m.days["2027-01-02"]), ["trip:middle"]);
  assert.equal(m.days["2027-01-03"], undefined, "past the grid");
  assert.deepEqual(ids(m.days["2026-12-04"]), ["job:end"]);
  assert.deepEqual(ids(m.days["2026-12-08"]), ["course:start"]);
  assert.deepEqual(m.sometime.map((e: { id: string }) => e.id), ["winter"]);
  const all = Object.values(m.days).flat().map((x) => x.e.id);
  assert.ok(!all.includes("year") && !all.includes("undated") && !all.includes("other-month"));
});

test("a short span that began before the grid shows from the grid's first day", () => {
  const g = monthGrid("2026-12");
  const m = placeMonth([ev("trip", "2026-11-20", { end: "2026-12-02" })], g, "2026-12");
  assert.deepEqual(ids(m.days["2026-11-29"]), ["trip:middle"]);
  assert.deepEqual(ids(m.days["2026-12-02"]), ["trip:end"]);
});

test("today shows what is still going on: long spans and ones with no end yet", () => {
  const g = monthGrid("2026-12");
  const m = placeMonth([
    ev("job", "2020-01-06", { end: "2027-03-01" }), // long, in progress
    ev("old-job", "2020-01-06", { end: "2026-12-04" }), // long, ended before today
    ev("course", "2026-12-08", { ongoing: true }), // no end, began a week ago
    ev("membership", "2024-05-02", { ongoing: true }), // no end, began long ago
    ev("later", "2026-12-20", { ongoing: true }), // starts after today
  ], g, "2026-12", "2026-12-15");
  assert.deepEqual(ids(m.days["2026-12-15"]), ["job:ongoing", "course:ongoing", "membership:ongoing"]);
  assert.deepEqual(ids(m.days["2026-12-08"]), ["course:start"]);
  assert.deepEqual(ids(m.days["2026-12-09"]), ["course:middle"], "a recent one is on the days up to today");
  assert.deepEqual(ids(m.days["2026-12-16"]), [], "nothing is guessed past today");
  assert.deepEqual(ids(m.days["2026-12-20"]), ["later:start"]);
  assert.deepEqual(ids(m.days["2026-12-04"]), ["old-job:end"]);
});

test("without today, nothing is added", () => {
  const g = monthGrid("2026-12");
  const m = placeMonth([ev("job", "2020-01-06", { end: "2027-03-01" })], g, "2026-12");
  assert.deepEqual(Object.values(m.days).flat(), []);
});

test("days that continue an event are the ones drawn dashed", () => {
  assert.deepEqual(["one", "start", "middle", "end", "ongoing"].map((p) => continues(p as never)), [false, false, true, true, true]);
});

test("a work ticket is on each day it had activity, once, and nowhere else", () => {
  const g = monthGrid("2026-12");
  const t = { ...ev("todo:fix-login", "2026-12-01", { ongoing: true }), kind: "todo", activity: ["2026-12-01", "2026-12-03", "2026-12-15"] } as never;
  const m = placeMonth([t], g, "2026-12", "2026-12-15");
  assert.deepEqual(ids(m.days["2026-12-01"]), ["todo:fix-login:one"]);
  assert.deepEqual(ids(m.days["2026-12-02"]), []);
  assert.deepEqual(ids(m.days["2026-12-03"]), ["todo:fix-login:one"]);
  assert.deepEqual(ids(m.days["2026-12-15"]), ["todo:fix-login:one"], "not again as ongoing");
});
