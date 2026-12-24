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

test("zoomed out, milestones get cards first and lesser events the room left; a month or year date is a ring", () => {
  const s = scene([ev("small", "2000", { importance: 4 }), ev("big", "2012-05-01", { importance: 8 })]);
  assert.deepEqual(s.cards.map((c) => c.e.id), ["big", "small"]);
  const full = scene([...Array.from({ length: 12 }, (_, i) => ev(`big${i}`, `${1990 + 3 * i}-05-01`, { importance: 8 })), ev("small", "2010", { importance: 4 })], 400);
  assert.ok(full.cards.length && full.cards.every((c) => c.e.id !== "small"));
  assert.equal(s.dots.find((d) => d.e.id === "small")?.fuzzy, true);
});

test("ticks are years zoomed out and months zoomed in", () => {
  assert.ok(scene([]).ticks.every((k) => /^\d{4}$/.test(k.label)));
  const close = scene([], 1000, 600, new Date("2020-01-01").getTime(), new Date("2020-07-01").getTime());
  assert.ok(close.ticks.some((k) => k.label === "Mar 2020"));
});

test("the window stays between a week and 150 years, near the life; detail follows the zoom", () => {
  const [a, b] = clampWindow(now, now + 1000, birth, now);
  assert.equal(Math.round((b - a) / 86_400_000), 7);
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

// A made-up life: points, spans, and points inside spans.
const life = Array.from({ length: 160 }, (_, i) => {
  const y = 1990 + Math.floor((i * 37) / 160), md = `${String(((i * 7) % 12) + 1).padStart(2, "0")}-${String(((i * 11) % 27) + 1).padStart(2, "0")}`;
  return ev(`e${i}`, `${y}-${md}`, { lane: ["home", "education", "career", "travel", "life"][i % 5], importance: ((i * 7) % 10) + 1, summary: "x",
    ...(i % 6 === 0 ? { end: `${y + 1}-${md}`, end_precision: "day", org: i % 4 ? { id: `o${i % 9}`, name: `Org ${i % 9}` } : null } : {}), ...(i % 6 === 1 ? { parent_id: `e${i - 1}` } : {}) });
});
const DAY = 86_400_000;
const draw = (w0: number, w1: number, prev?: { scene: ReturnType<typeof buildScene>; w0: number; w1: number }) =>
  buildScene({ events: life, birth, w0, w1, W: 390, H: 640, now, laneOrder: ["life", "career", "home", "education", "travel"], measure: estimate, pad: 195, prev });

test("moved along, what stays on screen stays at its height, and cards keep their place", () => {
  for (const span of [2 * YEAR, 6 * YEAR, 15 * YEAR]) {
    let w0 = startOf("1995-01-01"), was = draw(w0, w0 + span);
    let kept = 0, all = 0;
    for (let i = 0; i < 40; i++) {
      const to = w0 + span * 0.3, next = draw(to, to + span, { scene: was, w0, w1: w0 + span });
      assert.equal(next.trunkY, was.trunkY, "the trunk");
      const dx = 0.3 * 390;
      for (const c of next.cards) {
        const old = was.cards.find((o) => o.e.id === c.e.id);
        // one that was, and still is, wholly on screen
        if (!old || old.left < 0 || old.left + was.card.w > 390 || c.leader.x < was.card.w || c.leader.x > 390 - was.card.w) continue;
        all++;
        if (c.top === old.top && Math.abs(c.left - (old.left - dx)) <= 1) kept++;
      }
      was = next; w0 = to;
    }
    assert.ok(all && kept >= all * 0.9, `${span / YEAR} years: ${kept} of ${all} cards kept their place`);
  }
});

test("with an event in view there is always a card, however far in", () => {
  const long = ev("long", "2000-01-01", { end: "2012-01-01", end_precision: "day" });
  for (const span of [7 * DAY, 60 * DAY, YEAR, 8 * YEAR, 40 * YEAR]) for (let i = 0; i < 60; i++) {
    const w0 = startOf("1990-06-01") + i * 200 * DAY, s = draw(w0, w0 + span);
    const inView = s.dots.some((d) => d.cx >= 0 && d.cx <= 390) || s.branches.some((b) => { const [, x0, x1] = b.body.match(/^M(\S+) \S+H(\S+?)(?:M|$)/)!; return Number(x1) > 0 && Number(x0) < 390; });
    if (inView) assert.ok(s.cards.some((c) => c.left + s.card.w > 0 && c.left < 390), `${span / DAY} days from ${new Date(w0).toISOString().slice(0, 10)}`);
  }
  const s = scene([long], 390, 640, startOf("2005-03-01"), startOf("2005-03-08"));
  assert.deepEqual(s.cards.map((c) => c.e.id), ["long"], "in the middle of something long, its card");
});

test("a week wide, the axis shows days and nothing is drawn far past the edges", () => {
  const w0 = startOf("2005-03-28"), s = scene([ev("long", "1990-01-01", { ongoing: true })], 390, 640, w0, w0 + 7 * DAY);
  assert.deepEqual(s.ticks.map((k) => k.label).slice(0, 3), ["29 Mar", "Apr 2005", "3 Apr"]);
  for (const n of `${s.branches[0].body} ${s.branches[0].hit}`.match(/-?\d+(\.\d+)?/g)!) assert.ok(Math.abs(Number(n)) < 1500, n);
});

// Trips and their flights: each trip has a flight on its first and its last day.
const trip = (id: string, start: string, end: string, importance: number, more: Record<string, unknown> = {}) => [
  ...[start, end].map((d, i) => ev(`${id}-flight${i}`, d, { lane: "travel", importance: 2, parent_id: id, summary: "Flew" })),
  ev(id, start, { end, end_precision: "day", lane: "travel", importance, summary: "A trip", ...more }),
];
const porto = trip("porto", "2026-10-20", "2026-10-26", 8);
const near = (events: unknown[], W: number, w0: number, w1: number, prev?: { scene: ReturnType<typeof buildScene>; w0: number; w1: number }) =>
  buildScene({ events: events as never, birth, w0, w1, W, H: 640, now, laneOrder: ["life", "career", "home", "travel"], measure: estimate, pad: W / 2, prev });
const onScreen = (s: ReturnType<typeof buildScene>, W: number) => s.cards.filter((c) => c.leader.x >= 0 && c.leader.x <= W).map((c) => c.e.id);
const flight = (id: string) => id.includes("-flight");
const mid = startOf("2026-10-23");

test("a trip gets a card before its flights, whether it is a dot or a line", () => {
  for (const W of [390, 1000]) for (const days of [9, 14, 26, 60, 150, 365, 1200]) {
    const w0 = mid - (days / 2) * DAY, s = near(porto, W, w0, w0 + days * DAY), at = `${W}px, ${days} days`;
    assert.equal(s.cards[0]?.e.id, "porto", at);
    assert.equal(s.cards.filter((c) => c.e.id === "porto").length, 1, at);
    const line = s.branches.find((b) => b.e.id === "porto");
    if (days <= 60) assert.ok(line, `${at}: drawn as a line`);
    // the leader starts at the line, or at the dot
    const y = line ? Number(line.body.match(/^M\S+ (\S+)H/)![1]) : s.dots.find((d) => d.e.id === "porto")!.y;
    assert.ok(Math.abs(s.cards[0].leader.y1 - y - 7) < 0.2, `${at}: the leader starts at ${s.cards[0].leader.y1}, the trip is at ${y}`);
  }
  const s = near(porto, 390, startOf("2026-10-10"), startOf("2026-11-05"));
  assert.ok(onScreen(s, 390).includes("porto"), "the window it was seen in");
  assert.equal(s.card.h, 102, "room for its summary");
});

test("moved along or zoomed, a flight never keeps a card its trip could have", () => {
  for (const W of [390, 1000]) for (const days of [9, 14, 26, 60]) {
    const span = days * DAY;
    // from where only the first flight is in view, past the trip, to where only the last one is
    let w0 = startOf("2026-10-20") + 0.6 * DAY - span, was = near(porto, W, w0, w0 + span);
    for (let i = 0; i < 24; i++) {
      const to = w0 + (span + 5 * DAY) / 24, next = near(porto, W, to, to + span, { scene: was, w0, w1: w0 + span });
      const px = (d: string) => ((startOf(d) - to) / span) * W;
      const seen = Math.min(px("2026-10-27"), W) - Math.max(px("2026-10-20"), 0);
      const cards = onScreen(next, W);
      if (seen > 20) assert.ok(cards.includes("porto"), `${W}px, ${days} days, step ${i}: ${cards}`);
      assert.equal(new Set(next.cards.map((c) => c.e.id)).size, next.cards.length, "one card each");
      was = next; w0 = to;
    }
  }
  // a drawing where the flights had the cards, as it was before the trip came in
  const w0 = startOf("2026-10-10"), w1 = startOf("2026-11-05");
  const before = near(porto.filter((e) => flight((e as { id: string }).id)), 390, w0, w1);
  assert.ok(onScreen(before, 390).every(flight) && before.cards.length);
  assert.ok(onScreen(near(porto, 390, w0, w1, { scene: before, w0, w1 }), 390).includes("porto"));
});

test("with trips close together, every trip that fits has a card before any flight", () => {
  const all = [...trip("rome", "2026-09-12", "2026-09-17", 3), ...porto, ...trip("boston", "2026-11-06", "2026-11-09", 5), ev("dinner", "2026-10-30", { lane: "life", importance: 3 })];
  for (const W of [390, 1000]) for (const days of [60, 90, 150]) {
    const w0 = startOf("2026-10-12") - (days / 2) * DAY, s = near(all, W, w0, w0 + days * DAY), ids = s.cards.map((c) => c.e.id);
    const firstFlight = ids.findIndex(flight), last = Math.max(...["rome", "porto", "boston", "dinner"].map((t) => ids.indexOf(t)));
    assert.equal(ids[0], "porto", `${W}px, ${days} days: ${ids}`);
    assert.ok(firstFlight < 0 || firstFlight > last, `${W}px, ${days} days: ${ids}`);
  }
});

test("an event inside a trip that matters more than the trip comes before it, and the flights last", () => {
  const events = [...porto, ev("engaged", "2026-10-25", { lane: "life", importance: 9, parent_id: "porto" })];
  for (const W of [390, 1000]) for (const days of [9, 14, 26]) {
    const w0 = mid - (days / 2) * DAY, ids = near(events, W, w0, w0 + days * DAY).cards.map((c) => c.e.id);
    assert.equal(ids[0], "engaged", `${W}px, ${days} days: ${ids}`);
    if (W / days > 60) assert.equal(ids[1], "porto", `${W}px, ${days} days: ${ids}`);
  }
});

test("a long job, or a span still going on, has no card while there are points to show", () => {
  const events = [ev("job", "2024-01-01", { end: "2026-11-30", end_precision: "day", importance: 9 }), ev("band", "2026-10-15", { ongoing: true, importance: 9, lane: "life" }),
    ev("dinner", "2026-10-23", { lane: "life", importance: 3 })];
  for (const W of [390, 1000]) for (const days of [9, 26, 60, 365, 1200]) {
    const w0 = mid - (days / 2) * DAY;
    assert.deepEqual(near(events, W, w0, w0 + days * DAY).cards.map((c) => c.e.id), ["dinner"], `${W}px, ${days} days`);
  }
});
