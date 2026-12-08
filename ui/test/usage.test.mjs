import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({ entryPoints: ["src/usage.ts"], bundle: true, format: "esm", write: false });
const { describeUsage, fmtBytes } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));

const report = (over = {}) => ({
  days: 30, recording: true,
  totals: { calls: 40, bytes: 123456, searches: 10, empty_searches: 3, errors: 1, visits: 4, calls_per_visit: 10 },
  notes: [{ id: "note:a", name: "<b>Core</b>", kind: "note", size: 800, reads: 9, visits: 4, bytes_served: 7200, surfaced: 5, last_read: "2026-12-06T00:00:00Z" }],
  empty_searches: { count: 3, of_searches: 10, recent: [] },
  visits: [
    { visit: "sess-1", calls: 7, bytes: 900, searches: 3, empty_searches: 1, reads: 2, notes_read: 2, first_at: "", last_at: "", client_session: true },
    { visit: "visit-2", calls: 3, bytes: 12000, searches: 1, empty_searches: 0, reads: 1, notes_read: 1, first_at: "", last_at: "", client_session: false },
  ],
  suggestions: [{ action: "merge", ids: ["note:a", "note:b"], names: ["A", "B"], reason: "read together in 3 visits" }],
  ...over,
});

test("sizes are written the short way", () => {
  assert.equal(fmtBytes(12), "12 B");
  assert.equal(fmtBytes(1500), "1.5 kB");
  assert.equal(fmtBytes(48000), "48 kB");
  assert.equal(fmtBytes(2_400_000), "2.4 MB");
});

test("the headline counts calls, visits and misses", () => {
  const d = describeUsage(report());
  assert.equal(d.headline, "40 tool calls in 4 visits over the last 30 days (10 per visit), 123 kB returned.");
  assert.equal(d.searches, "3 of 10 searches found nothing (30%).");
  assert.equal(d.notice, "");
  assert.equal(d.empty, false);
});

test("a visit without a client session says so; suggestions get a label and the names", () => {
  const d = describeUsage(report());
  assert.equal(d.visits[0].who, "sess-1");
  assert.equal(d.visits[1].who, "Visit 2 (no session id)");
  assert.deepEqual(d.suggestions[0], { label: "Merge", names: "A + B", reason: "read together in 3 visits", words: [] });
  assert.equal(d.notes[0].name, "<b>Core</b>"); // kept as text; the page sets it with textContent
  assert.equal(d.notes[0].size, "800 B");
});

test("an install with the log switched off says so, and an unused one has nothing to show", () => {
  assert.match(describeUsage(report({ recording: false })).notice, /switched off/);
  const none = describeUsage(report({ totals: { calls: 0, bytes: 0, searches: 0, empty_searches: 0, errors: 0, visits: 0, calls_per_visit: null }, notes: [], visits: [], suggestions: [] }));
  assert.equal(none.empty, true);
  assert.equal(none.headline, "No tool calls in the last 30 days.");
  assert.equal(none.searches, "No searches yet.");
});

test("missed searches show their words once each, and the new suggestions get labels", () => {
  const d = describeUsage(report({
    keeps_words: true,
    empty_searches: { count: 3, of_searches: 10, recent: [{ at: "b", visit: "v", words: "quarterly money" }, { at: "a", visit: "v" }, { at: "c", visit: "w", words: "quarterly money" }] },
    suggestions: [
      { action: "retitle", ids: ["note:a"], names: ["Budget"], words: ["quarterly money"], reason: "r" },
      { action: "hard_to_find", ids: ["note:b"], names: ["Deep"], words: [], reason: "h" },
      { action: "unread", ids: ["note:c"], names: ["Skimmed"], words: [], reason: "u" },
    ],
  }));
  assert.deepEqual(d.missedWords, ["quarterly money"]);
  assert.deepEqual(d.suggestions.map((s) => s.label), ["Retitle", "Make easier to find", "Clarify or drop"]);
  assert.deepEqual(d.suggestions[0].words, ["quarterly money"]);
  assert.match(d.privacy, /only you see your own/);
  assert.match(describeUsage(report()).privacy, /never note text or what was searched for/, "an older service keeps no words and says so");
});
