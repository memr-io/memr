import { test } from "node:test";
import assert from "node:assert/strict";
import { OVERLAY_PAD, OVERLAY_ROW, overlayScene } from "../src/core/overlay-scene.ts";
import type { OverlayEvent, OverlayLane } from "../src/lib/host.ts";

const t = (iso: string) => new Date(`${iso}T00:00:00`).getTime();
const lane = (id: string, over: Partial<OverlayLane> = {}): OverlayLane => ({ id, label: id.toUpperCase(), added: true, shown: true, position: 0, ...over });
const ev = (id: string, overlay: string, start: string, end: string | null = null, importance = 5): OverlayEvent =>
  ({ id, overlay, title: id, summary: "", importance, start, start_precision: "day", end, end_precision: end ? "day" : null, ongoing: false });

const base = { w0: t("2000-01-01"), w1: t("2010-01-01"), W: 1000, top: 300, now: t("2026-01-01") };

test("only lanes that are added and shown get a row, in their order", () => {
  const s = overlayScene({ ...base, lanes: [lane("b", { position: 1 }), lane("a", { position: 0 }), lane("c", { shown: false }), lane("d", { added: false, shown: false })], events: [] });
  assert.deepEqual(s.rows.map((r) => r.id), ["a", "b"]);
  assert.equal(s.height, OVERLAY_PAD + 2 * OVERLAY_ROW);
  assert.equal(s.rows[0].y, 300 + OVERLAY_PAD + OVERLAY_ROW / 2);
});

test("no shown lane: no room taken", () => {
  assert.equal(overlayScene({ ...base, lanes: [lane("a", { shown: false })], events: [ev("x", "a", "2005-01-01")] }).height, 0);
});

test("a day is a dot, a span is a bar, and what is out of view or in another lane is left out", () => {
  const s = overlayScene({ ...base, lanes: [lane("a"), lane("b", { position: 1, group: "Sports" })], events: [
    ev("day", "a", "2005-01-01"), ev("span", "b", "2004-01-01", "2006-01-01"), ev("old", "a", "1980-01-01"), ev("elsewhere", "zz", "2005-01-01"),
  ] });
  const by = Object.fromEntries(s.marks.map((m) => [m.e.id, m]));
  assert.deepEqual(Object.keys(by).sort(), ["day", "span"]);
  assert.equal(by.day.dot, true);
  assert.equal(by.span.dot, false);
  assert.ok(Math.abs(by.span.x0 - 400) < 1 && Math.abs(by.span.x1 - 600) < 1, `${by.span.x0} ${by.span.x1}`);
  assert.equal(by.span.y, s.rows[1].y);
  assert.equal(s.rows[1].label, "B · Sports");
});

test("a year-only date covers its year; an ongoing event runs to now", () => {
  const s = overlayScene({ ...base, w1: t("2030-01-01"), W: 3000, lanes: [lane("a")], events: [
    { ...ev("y", "a", "2005"), start_precision: "year" }, { ...ev("on", "a", "2020-01-01"), ongoing: true },
  ] });
  const by = Object.fromEntries(s.marks.map((m) => [m.e.id, m]));
  assert.equal(by.y.dot, false, "a whole year is wide enough for a bar");
  assert.ok(by.on.x1 > by.on.x0 + 50);
});

test("a lane named after its group is not named twice", () => {
  const s = overlayScene({ ...base, lanes: [lane("a", { label: "US current events", group: "US current events" })], events: [ev("x", "a", "2005-01-01")] });
  assert.equal(s.rows[0].label, "US current events");
});
