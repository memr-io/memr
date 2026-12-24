import { test } from "node:test";
import assert from "node:assert/strict";

const { layoutLines, branchAt, lineKey } = await import("../src/lib/graph-layout.ts");

const DAY = 86_400_000;
const Y = (y, m = 0) => Date.UTC(y, m, 1);
const x = (t) => (t - Y(1990)) / (30 * DAY); // 30 days per pixel
const span = (id, lane, org, from, to, extra = {}) => ({
  id, lane, org, orgName: org ? org.toUpperCase() : null, importance: 5,
  lo: Y(from), loHi: Y(from) + DAY, hiLo: to ? Y(to) : Y(2030), hi: to ? Y(to) + DAY : Y(2030), ongoing: !to, ...extra,
});
const opts = (over = {}) => ({
  x, split: () => true, laneRank: (l) => ["career", "education", "home"].indexOf(l), chainGap: 62 * DAY, minPx: 16,
  visible: () => true, ...over,
});

test("an org's spans share one line; different orgs never do, even back-to-back or overlapping", () => {
  const r = layoutLines([
    span("adt1", "career", "adt", 2000, 2004),
    span("xy1", "career", "xypro", 2004, 2008), // back-to-back with adt1, other org
    span("adt2", "career", "adt", 2005, 2010), // overlaps xy1
    span("xy2", "career", "xypro", 2008, 2012),
  ], opts());
  const by = Object.fromEntries(r.placed.map((p) => [p.span.id, p]));
  assert.equal(by.adt1.track, by.adt2.track, "ADT shares a line");
  assert.equal(by.xy1.track, by.xy2.track, "XYPRO shares a line");
  assert.notEqual(by.adt1.track, by.xy1.track, "different orgs, different lines");
  assert.equal(by.xy2.chainIn, true, "back-to-back XYPRO spans chain");
  assert.equal(by.xy1.chainIn, false);
  assert.equal(by.adt1.line.name, "ADT");
});

test("overlapping spans of one org get their own row, never the same track", () => {
  const r = layoutLines([span("a", "career", "adt", 2000, 2008), span("b", "career", "adt", 2003, 2005)], opts());
  const [a, b] = r.placed;
  assert.notEqual(a.track, b.track);
  assert.equal(a.line, b.line);
  assert.equal(a.line.rows, 2);
});

test("no org: the lane's default line; lanes keep their own lines", () => {
  const r = layoutLines([span("a", "career", null, 2000, 2004), span("b", "career", "adt", 2001, 2006), span("c", "education", null, 1995, 2000)], opts());
  const by = Object.fromEntries(r.placed.map((p) => [p.span.id, p]));
  assert.equal(new Set(r.placed.map((p) => p.track)).size, 3);
  assert.equal(by.a.line.name, null);
  assert.equal(by.a.line.key, "career");
});

test("order is by lane, then first appearance, and is stable", () => {
  const list = [span("x", "career", "later", 2010, 2014), span("y", "career", "first", 2000, 2004), span("z", "education", null, 1990, 1996)];
  const a = layoutLines(list, opts()).lines.map((l) => l.key);
  const b = layoutLines([...list].reverse(), opts()).lines.map((l) => l.key);
  assert.deepEqual(a, b);
  assert.deepEqual(a, [lineKey("career", "first", true), lineKey("career", "later", true), "education"]);
});

test("a lane that does not split gets one line, with rows for overlaps", () => {
  const r = layoutLines([span("a", "home", "h1", 2000, 2005), span("b", "home", "h2", 2005, 2010)], opts({ split: () => false }));
  assert.equal(r.lines.length, 1);
  assert.equal(r.tracks, 1);
  assert.equal(r.placed[1].chainIn, true);
});

test("short spans become dots unless they chain; ongoing spans keep their row", () => {
  const r = layoutLines([span("tiny", "career", "adt", 2000, null, { ongoing: false, hi: Y(2000) + 20 * DAY, hiLo: Y(2000) + 20 * DAY }), span("long", "career", "adt", 2001, 2005)], opts());
  assert.deepEqual(r.dots.map((d) => d.id), ["tiny"]);
  assert.equal(r.placed.length, 1);
  const o = layoutLines([span("cur", "career", "adt", 2010, null), span("next", "career", "adt", 2012, 2014)], opts());
  assert.notEqual(o.placed[0].track, o.placed[1].track, "nothing chains onto an ongoing span");
});

test("lines wholly out of view take no track", () => {
  const r = layoutLines([span("old", "career", "adt", 1995, 1998), span("now", "career", "xypro", 2010, 2014)], opts({ visible: (a, b) => b >= Y(2008) }));
  assert.deepEqual(r.placed.map((p) => p.span.id), ["now"]);
  assert.equal(r.tracks, 1);
  assert.equal(r.placed[0].track, 0);
});

test("branchAt finds the branch of the same org that covers a time", () => {
  const r = layoutLines([span("adt1", "career", "adt", 2000, 2004), span("xy1", "career", "xypro", 2002, 2008)], opts());
  assert.equal(branchAt(r.placed, lineKey("career", "xypro", true), Y(2003)).span.id, "xy1");
  assert.equal(branchAt(r.placed, lineKey("career", "xypro", true), Y(2010)), null);
  assert.equal(branchAt(r.placed, lineKey("career", "adt", true), Y(2003)).span.id, "adt1");
});

// A career lane shaped like a real life (dates rounded): jobs with year- and month-only ends, a promotion that starts the
// day the last role ends, a return to an earlier employer after another one, and an ongoing span. Spans of one employer
// must stay on its line, no two spans may share a track in an overlapping stretch, and nothing may come out NaN.
test("a real career: employers keep their lines, chained roles join, the ongoing return sits on the first employer's line", () => {
  const M = (y, m) => Date.UTC(y, m - 1, 1);
  const s = (id, org, a, b, ongoing = false) => ({
    id, lane: "career", org, orgName: org && org.toUpperCase(), importance: 9,
    lo: M(...a), loHi: M(...a) + 30 * DAY, hiLo: ongoing ? Date.UTC(2026, 10, 1) : M(...b), hi: ongoing ? Date.UTC(2026, 10, 1) : M(...b) + 30 * DAY, ongoing,
  });
  const jobs = [
    s("coop", "unisys", [2007, 9], [2011, 6]),
    s("unisys2", "unisys", [2011, 7], [2017, 1]),
    s("cc", "cardconnect", [2017, 1], [2020, 5]),
    s("adt1", "adt", [2020, 5], [2024, 4]),
    s("adt2", "adt", [2024, 4], [2024, 10]),
    s("xy", "xypro", [2024, 10], [2026, 3]),
    s("adt3", "adt", [2025, 7], null, true), // overlaps xypro, returns to the ADT line
    s("redners", null, [2002, 9], [2005, 6]),
    s("wf", null, [2005, 6], [2009, 11]),
  ];
  const r = layoutLines(jobs, opts({ x: (t) => (t - Y(1987)) / (30 * DAY) }));
  const by = Object.fromEntries(r.placed.map((p) => [p.span.id, p]));
  assert.equal(r.placed.length, jobs.length, "every job is a branch");
  assert.equal(by.unisys2.chainIn, true, "the role that starts the month after the co-op ends chains onto it");
  assert.equal(by.adt2.chainIn, true);
  assert.equal(by.adt1.track, by.adt2.track);
  assert.equal(by.adt3.line, by.adt1.line, "the return to ADT is on ADT's line");
  assert.notEqual(by.adt3.track, by.xy.track, "overlapping XYPRO is on its own line");
  assert.equal(by.wf.chainIn, true, "unlabelled jobs share the lane's default line and chain");
  assert.equal(by.redners.line, by.wf.line);
  const tracks = new Set(r.placed.map((p) => p.track));
  assert.ok([...tracks].every((t) => Number.isInteger(t) && t >= 0), "no NaN or negative tracks");
  // Two spans on the same track never overlap in time, except where one chains onto the other.
  for (const a of r.placed) for (const b of r.placed) {
    if (a === b || a.track !== b.track || a.next === b || b.next === a) continue;
    assert.ok(a.span.hi <= b.span.lo || b.span.hi <= a.span.lo, `${a.span.id} and ${b.span.id} overlap on track ${a.track}`);
  }
});

test("lines past the edges share tracks where they do not meet, and never move those in view", () => {
  const list = [span("now", "career", "a", 2010, 2014), span("old1", "career", "b", 1990, 1994), span("old2", "career", "c", 1996, 2000), span("old3", "career", "d", 1991, 1999)];
  const near = (a, b) => b >= Y(2008) && a <= Y(2016);
  const r = layoutLines(list, opts({ visible: near, beyond: { visible: () => true, most: 2 } }));
  const at = Object.fromEntries(r.placed.map((p) => [p.span.id, p.track]));
  assert.deepEqual(at, { now: 0, old1: 0, old2: 0, old3: 1 });
  const kept = layoutLines(list, opts({ visible: (a) => a < Y(2008), keep: new Map(r.lines.map((l) => [l.key, l.track0])), beyond: { visible: () => true, most: 2 } }));
  assert.deepEqual(Object.fromEntries(kept.placed.map((p) => [p.span.id, p.track])), at, "come into view, they stay where they were");
  assert.deepEqual(layoutLines(list, opts({ visible: near, beyond: { visible: () => true, most: 1 } })).placed.map((p) => p.span.id).sort(), ["now", "old1", "old2"], "no room: left out");
});
