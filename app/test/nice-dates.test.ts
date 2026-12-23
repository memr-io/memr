import { test } from "node:test";
import assert from "node:assert/strict";
import { dueWords, niceDate, niceDates } from "../src/core/nice-dates.ts";

test("a date is said as precisely as it is known, without a year already said", () => {
  assert.equal(niceDate("1996"), "1996");
  assert.equal(niceDate("1996-03"), "Mar 1996");
  assert.equal(niceDate("1996-03-01"), "Mar 1, 1996");
  assert.equal(niceDate("1996-03-01", "1996"), "Mar 1");
});

test("a span says what its two ends share once", () => {
  assert.equal(niceDates({ start: "2031-03-03", end: "2031-03-08" }), "Mar 3 – 8, 2031");
  assert.equal(niceDates({ start: "2031-03-03", end: "2031-03-08" }, "2031"), "Mar 3 – 8");
  assert.equal(niceDates({ start: "2031-01-30", end: "2031-02-02" }), "Jan 30 – Feb 2, 2031");
  assert.equal(niceDates({ start: "1996-03", end: "1996-05" }), "Mar – May 1996");
  assert.equal(niceDates({ start: "2026-12-30", end: "2027-01-02" }, "2026"), "Dec 30, 2026 – Jan 2, 2027");
  assert.equal(niceDates({ start: "1996", end: "1998" }), "1996 – 1998");
  assert.equal(niceDates({ start: "1996-03-01", end: "1996-03-01" }), "Mar 1, 1996");
  assert.equal(niceDates({ start: "1999-04-02", ongoing: true }, "1999"), "Apr 2, 1999 – now");
});

test("pieces, a missing start and no date at all", () => {
  assert.equal(niceDates({ start: "2001-02-03", ongoing: true, spans: [{ start: "2001-02-03", end: "2004-05-06" }, { start: "2007-08-09", end: null }] }), "Feb 3, 2001 – May 6, 2004, Aug 9, 2007 – now");
  assert.equal(niceDates({ start: null, end: "2020" }), "until 2020");
  assert.equal(niceDates({ start: null }), "No date yet");
});

test("a due day is said from today", () => {
  const now = "2026-12-22"; // a Tuesday
  assert.equal(dueWords("2026-12-22", now), "Today");
  assert.equal(dueWords("2026-12-23", now), "Tomorrow");
  assert.equal(dueWords("2026-12-21", now), "Yesterday");
  assert.equal(dueWords("2026-12-25", now), "Friday");
  assert.equal(dueWords("2026-12-29", now), "Dec 29");
  assert.equal(dueWords("2027-01-02", now), "Jan 2, 2027");
  assert.equal(dueWords("soon", now), "soon");
});
