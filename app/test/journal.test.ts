import { test } from "node:test";
import assert from "node:assert/strict";
import { byDay, daySections, groupJournal, journalText } from "../src/core/journal.ts";

const ev = (id: string, start: string | null, importance = 0) => ({ id, start, importance }) as never;

test("the journal is its entries by day, newest first, and nothing else", () => {
  const got = byDay([ev("a", "2026-12-23"), ev("job", "2026-12-23", 5), ev("b", "2026-12-24"), ev("c", "2026-12-23"), ev("d", null)]);
  assert.deepEqual(got.map((g) => [g.day, g.events.map((e) => e.id)]), [["2026-12-24", ["b"]], ["2026-12-23", ["a", "c"]]]);
});

test("an entry says its whole text; details that are something else come after it", () => {
  assert.deepEqual(journalText({ title: "Ran errands and…", detail: "Ran errands and got the watch." }), { text: "Ran errands and got the watch.", more: "" });
  assert.deepEqual(journalText({ title: "Dinner", detail: "Dinner\nat the lake" }), { text: "Dinner\nat the lake", more: "" });
  assert.deepEqual(journalText({ title: "Dinner", detail: "The grill gave out." }), { text: "Dinner", more: "The grill gave out." });
  assert.deepEqual(journalText({ title: "Dinner" }), { text: "Dinner", more: "" });
});

test("a day's own events come before what was only going on; a last day is the day's own", () => {
  const at = (id: string, part: string, importance = 5) => ({ e: ev(id, "2026-12-24", importance), part }) as never;
  const s = daySections([at("job", "ongoing"), at("trip", "middle"), at("party", "one"), at("pool", "one", 0), at("course", "end")]);
  assert.deepEqual([s.happened.map((x) => x.e.id), s.journal.map((e) => e.id), s.goingOn.map((x) => x.e.id)], [["party", "course"], ["pool"], ["job", "trip"]]);
});

test("a day's new journal entries are one row of Recent changes; one alone, an edit and an undone one are not", () => {
  const c = (change: number, at: string, journal = true, more = {}) => ({ change, at, reverted: false, entries: [{ id: `ev:${change}`, action: "create", ...(journal ? { journal } : {}) }], ...more }) as never;
  const rows = groupJournal([
    c(9, "2026-12-24T18"), c(8, "2026-12-24T17", false), c(7, "2026-12-24T16"), c(6, "2026-12-24T15", true, { reverted: true }),
    c(5, "2026-12-24T14", true, { entries: [{ id: "ev:5", action: "update", journal: true }] }), c(4, "2026-12-23T10"),
  ], (iso) => iso.slice(0, 10));
  assert.deepEqual(rows.map((r) => ("change" in r ? r.change.change : r.journal.map((x) => x.change))), [[9, 7], 8, 6, 5, 4]);
});
