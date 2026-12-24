// The timeline graph as a scene: where the trunk, branches, dots, labels, cards and axis go for a window of time and a size.
// Pure (no drawing), so it is tested on its own and drawn by ui/LifeGraph.tsx with react-native-svg. Its line layout is
// lib/graph-layout.ts.
//
// A trunk runs from birth to today. Single events are dots on it, with a card below for the most important ones that fit.
// Anything with a span forks off the trunk above it and merges back when it ends; back-to-back spans on one line stay one branch.
// A short span (a trip) can have a card too, ahead of the lesser events inside it (its flights).
// Dates known only to the month or year bend across that window, and such a point is a ring.
// Straight from the DOM-free modules (not through ./shared, whose api.ts node's test runner can't strip), as core/markdown.ts does.
import { bounds } from "../lib/dates.js";
import { branchAt, layoutLines, lineKey, type LaneSpan, type Line, type Placed } from "../lib/graph-layout.js";
import { plain } from "../lib/plain.js";
import type { EventSummary } from "./shared";

export const DAY = 86_400_000;
export const YEAR = 365.25 * DAY;
export const MIN_SPAN = 7 * DAY;
export const MAX_SPAN = 150 * YEAR;
const CHAIN_GAP = 62 * DAY;
/** A span that has ended and is no longer than this is a happening (a trip) more than a stretch of life (a job): it gets a card as a point does. */
const SHORT_SPAN = 62 * DAY;
export const AXIS_H = 30;
const TRACK_GAP = 24;
const MIN_TRACK_GAP = 12;
const MAX_TRACK_GAP = 32;
const ROOMY_GAP = 20;
const CARD_W = 184;
const CARD_H = 102;
const CARD_ROWS = 2;
const MILESTONE = 7;
const ANY_CARD_SPAN = 12 * YEAR;
const MIN_BRANCH_PX = 16;
const LANE_PRIORITY: Record<string, number> = { life: 0, relationship: 1, career: 2, education: 3, home: 4, band: 5, travel: 6, other: 7 };
const MINOR_LANES = new Set(["home", "band", "travel"]);
export const VARIANTS = 5;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const ms = (iso: string) => new Date(`${iso}T00:00:00`).getTime();
export const startOf = (iso: string) => ms(bounds(iso)[0]);
const endOf = (iso: string) => ms(bounds(iso)[1]) + DAY;
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const r1 = (v: number) => Math.round(v * 10) / 10;

/** Text width in pixels (a canvas on the web, an estimate elsewhere). */
export type Measure = (text: string, size: number, weight: number) => number;
/** About right for a system sans-serif when nothing better is at hand. */
export const estimate: Measure = (text, size, weight) => text.length * size * (weight >= 600 ? 0.58 : 0.54);

export interface SceneInput {
  events: EventSummary[];
  birth: number;
  w0: number;
  w1: number;
  W: number;
  H: number;
  now: number;
  /** Lane order, nearest the trunk first (the namespace's shown lanes). */
  laneOrder: string[];
  measure: Measure;
  /** Pixels to lay out past each edge, so the drawing can be slid that far before it has to be made again (default 0). What is
   *  on screen comes first: cards out there only take room those on screen leave. */
  pad?: number;
  /** The drawing before this one, when the graph was moved from it: lines keep their height and cards their place where they can,
   *  so what is on screen does not hop as it is drawn again. */
  prev?: { scene: Scene; w0: number; w1: number };
}

export interface SceneBranch {
  e: EventSummary;
  variant: number;
  ongoing: boolean;
  planned: boolean;
  curves: string[];
  /** The solid body and, for an event in pieces, the dotted stretches between them. */
  body: string;
  gaps: string;
  hit: string;
  joint: { x: number; y: number } | null;
  label: { x: number; y: number; tag: string; text: string; small: boolean; weight: number; at: number } | null;
}
export interface SceneDot { e: EventSummary; cx: number; y: number; r: number; fuzzy: boolean; prominent: boolean; planned: boolean; band: { x: number; w: number } | null }
export interface SceneCard { e: EventSummary; left: number; top: number; leader: { x: number; y1: number; y2: number }; date: string; row: number; /** The moment its leader points at. */ at: number }
export interface SceneTick { at: number; x: number; label: string; major: boolean }

export interface Scene {
  trunkY: number;
  trunk: { x0: number; x1: number; root: number };
  nowX: number | null;
  /** Where today's fade starts: an ongoing line fades out from here to today. */
  fadeFrom: number;
  /** Today, in view or not: where that fade ends. */
  fadeTo: number;
  ticks: SceneTick[];
  branches: SceneBranch[];
  dots: SceneDot[];
  cards: SceneCard[];
  card: { w: number; h: number };
  /** Track height, and the first track of each line in view. */
  gap: number;
  lines: Map<string, number>;
}

interface Branch {
  e: EventSummary;
  lo: number; loHi: number; hiLo: number; hi: number;
  ongoing: boolean;
  track: number;
  chainIn: boolean;
  prev: Branch | null;
  next: Branch | null;
  line: Line;
  placed: Placed<LaneSpan & { e: EventSummary }>;
}
interface Dot { e: EventSummary; lo: number; hi: number; fuzzy: boolean; branch: Branch | null; viaOrg?: boolean }

/** Keep a window between a week and 150 years wide, and near the life. */
export function clampWindow(a: number, b: number, birth: number, now: number): [number, number] {
  const span = clamp(b - a, MIN_SPAN, MAX_SPAN);
  const mid = clamp((a + b) / 2, birth - 10 * YEAR, now + 10 * YEAR);
  return [mid - span / 2, mid + span / 2];
}

/** The window that shows the whole life, from birth to `to` (today, or the last planned event), with a little room at each end.
 *  A life longer than the widest window (family history, say) keeps its recent end: today stays in view, and the rest is a drag away. */
export function fitWindow(birth: number, to: number, now: number): [number, number] {
  const pad = Math.min(to - birth, MAX_SPAN) * 0.04;
  const end = to + pad * 1.5;
  return clampWindow(Math.max(birth - pad, end - MAX_SPAN), end, birth, now);
}

/** The least important event worth loading at a zoom: everything within about three years, importance 5 and up across a life. */
export function minImportanceForSpan(spanMs: number): number {
  const t = Math.log(Math.max(spanMs / YEAR, 3) / 3) / Math.log(40 / 3);
  return Math.round(1 + 4 * Math.min(1, t));
}

/** A card's date: "4 Jul 2019", "Mar 2014 – Jun", "2001 – now". */
export function shortDate(e: EventSummary): string {
  const s = e.start!;
  const fmt = (d: string) => {
    const [y, m, day] = d.split("-");
    if (!m) return y;
    return day ? `${Number(day)} ${MONTHS[Number(m) - 1]} ${y}` : `${MONTHS[Number(m) - 1]} ${y}`;
  };
  if (e.end) return e.end.slice(0, 4) === s.slice(0, 4) && e.end.length > 4 ? `${fmt(s)} – ${fmt(e.end).replace(/ \d{4}$/, "")}` : `${fmt(s)} – ${fmt(e.end)}`;
  return e.ongoing ? `${fmt(s)} – now` : fmt(s);
}

/** Year ticks across the window, about 64 pixels apart at least, month ticks once a year is wide, and days once a month is. */
export function axisTicks(w0: number, w1: number, W: number, x: (t: number) => number): SceneTick[] {
  const pxPerYear = (W / (w1 - w0)) * YEAR;
  const out: SceneTick[] = [];
  const first = new Date(w0), last = new Date(w1);
  // A year wider than 600px has room for months (the current app's graph shows years only, however far in).
  const pxPerDay = pxPerYear / 365.25;
  const dayStep = [1, 2, 7, 14].find((s) => s * pxPerDay >= 58);
  if (dayStep) {
    const lastDay = { 1: 31, 2: 29, 7: 22, 14: 15 }[dayStep]!; // so the next month's first is not crowded
    for (let m = new Date(first.getFullYear(), first.getMonth(), 1); m <= last; m = new Date(m.getFullYear(), m.getMonth() + 1, 1)) {
      for (let day = 1; day <= lastDay; day += dayStep) {
        const d = new Date(m.getFullYear(), m.getMonth(), day);
        if (d.getMonth() !== m.getMonth() || d < first || d > last) continue;
        const month = MONTHS[d.getMonth()];
        out.push({ at: d.getTime(), x: r1(x(d.getTime())), label: day > 1 ? `${day} ${month}` : `${month} ${d.getFullYear()}`, major: day === 1 });
      }
    }
    return out;
  }
  const yearStep = pxPerYear >= 600 ? undefined : [1, 2, 5, 10, 20, 50].find((s) => s * pxPerYear >= 64);
  if (yearStep) {
    for (let y = Math.floor(first.getFullYear() / yearStep) * yearStep; y <= last.getFullYear(); y += yearStep) {
      out.push({ at: new Date(y, 0, 1).getTime(), x: r1(x(new Date(y, 0, 1).getTime())), label: String(y), major: y % (yearStep * 5) === 0 || yearStep >= 10 });
    }
  } else {
    const step = [1, 2, 3, 6].find((s) => (s * pxPerYear) / 12 >= 52) ?? 1;
    for (let d = new Date(first.getFullYear(), Math.floor(first.getMonth() / step) * step, 1); d <= last; d = new Date(d.getFullYear(), d.getMonth() + step, 1)) {
      const jan = d.getMonth() === 0;
      out.push({ at: d.getTime(), x: r1(x(d.getTime())), label: jan ? String(d.getFullYear()) : MONTHS[d.getMonth()], major: jan });
    }
  }
  return out;
}

/** The text, cut with an ellipsis to fit, or "" if not even a few letters fit. */
export function fit(measure: Measure, text: string, max: number, size: number, weight: number): string {
  if (measure(text, size, weight) <= max) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (measure(`${text.slice(0, mid).trimEnd()}…`, size, weight) <= max) lo = mid;
    else hi = mid - 1;
  }
  return lo >= 4 ? `${text.slice(0, lo).trimEnd()}…` : "";
}

export function buildScene(o: SceneInput): Scene {
  const { W, H, now, w0, w1, birth, measure } = o;
  const events = o.events.filter((e) => e.start);
  const pad = o.pad ?? 0;
  const span = w1 - w0;
  const x = (t: number) => ((t - w0) / span) * W;
  const xNow = x(now);
  const planned = (e: EventSummary) => !!e.start && startOf(e.start) > now;

  const dots: Dot[] = [];
  const spans = events.filter((e) => e.end || e.ongoing).map((e) => {
    const lo = Math.max(startOf(e.start!), birth), loHi = Math.max(endOf(e.start!), lo);
    const hi = e.end ? endOf(e.end) : now, hiLo = e.end ? startOf(e.end) : now;
    return { e, id: e.id, lane: e.lane, org: e.org?.id ?? null, orgName: e.org?.name ?? null, importance: e.importance, lo, loHi, hiLo: Math.max(hiLo, lo), hi: Math.max(hi, loHi), ongoing: !e.end };
  });
  const spanIds = new Set(spans.map((s) => s.e.id));
  const short = new Set(spans.filter((s) => !s.ongoing && s.hi - s.lo <= SHORT_SPAN).map((s) => s.e.id));
  const childSpans = spans.filter((s) => s.e.parent_id && spanIds.has(s.e.parent_id));
  const rank = (l: string) => { const i = o.laneOrder.indexOf(l); return i < 0 ? 99 : i; };
  const splitLane = (l: string) => !MINOR_LANES.has(l) || span < ANY_CARD_SPAN;
  // The size of a card, and how many rows of them there is room for.
  const narrow = W < 560;
  const cw = narrow ? 150 : CARD_W;
  const prev = o.prev?.scene;
  const panned = !!o.prev && Math.abs(o.prev.w1 - o.prev.w0 - span) < span * 1e-6;
  const described = (prev?.card.h ?? 0) >= CARD_H || events.some((e) => e.picture || (e.summary && (short.has(e.id) || (!e.end && !e.ongoing))));
  const ch = described ? CARD_H : 72; // two lines of title, the date, two of summary (LifeGraph sets their line heights)
  const rowH = ch + 14;
  let maxRows = clamp(Math.floor((H - AXIS_H - 80) / rowH), 1, CARD_ROWS);
  const inReach = (reach: number) => (a: number, b: number) => b >= w0 - reach && a <= w1 + reach;
  const roomFor = Math.floor((H - AXIS_H - 40 - (28 + maxRows * rowH)) / ROOMY_GAP); // tracks
  const lay = (keep?: ReadonlyMap<string, number>) => layoutLines(spans.filter((s) => !childSpans.includes(s)), {
    x, split: splitLane, laneRank: rank, chainGap: CHAIN_GAP, minPx: Math.max(MIN_BRANCH_PX, W * 0.03),
    visible: inReach(span * 0.05), keep,
    // Lines that are only past the edges join in where there is room for them, but only on as many tracks as leave those on screen
    // where they are.
    beyond: pad ? { visible: inReach((span * pad) / W), most: Math.floor((Math.min(H - (28 + maxRows * rowH), Math.max(H / 2, AXIS_H + 60)) - AXIS_H - 22) / MAX_TRACK_GAP) } : undefined,
  });
  const chooseLines = () => {
    const kept = lay(prev?.lines);
    if (!prev) return kept;
    // Holes left by lines that went out of view are closed once they waste room.
    const packed = lay();
    return kept.tracks > packed.tracks + 3 || (kept.tracks > packed.tracks && kept.tracks > roomFor) ? packed : kept;
  };
  const layout = chooseLines();
  // Many lines: the second row of cards makes way for them, or the top ones would run over the years.
  if (maxRows > 1 && layout.tracks * MIN_TRACK_GAP > H - AXIS_H - 22 - (28 + maxRows * rowH)) maxRows = 1;
  const branches: Branch[] = layout.placed.map((p) => ({
    e: p.span.e, lo: p.span.lo, loHi: p.span.loHi, hiLo: p.span.hiLo, hi: p.span.hi, ongoing: p.span.ongoing,
    track: p.track, chainIn: p.chainIn, prev: null, next: null, line: p.line, placed: p,
  }));
  const ofPlaced = new Map(branches.map((b) => [b.placed, b]));
  for (const b of branches) { b.prev = b.placed.prev ? ofPlaced.get(b.placed.prev) ?? null : null; b.next = b.placed.next ? ofPlaced.get(b.placed.next) ?? null : null; }
  const onLine = (s: { lane: string; org: string | null }, t: number): Branch | null => {
    if (!s.org) return null;
    const p = branchAt(layout.placed, lineKey(s.lane, s.org, splitLane(s.lane)), t);
    return p ? ofPlaced.get(p) ?? null : null;
  };
  for (const s of layout.dots) dots.push({ e: s.e, lo: s.lo, hi: s.hi, fuzzy: false, branch: onLine(s, s.lo), viaOrg: true });
  const byId = new Map(branches.map((b) => [b.e.id, b]));
  for (const s of childSpans) {
    const parent = byId.get(s.e.parent_id!) ?? null;
    dots.push({ e: s.e, lo: s.lo, hi: s.hi, fuzzy: s.e.start_precision !== "day", branch: parent && s.lo >= parent.lo && s.lo <= parent.hi ? parent : null });
  }
  for (const e of events) {
    if (e.end || e.ongoing) continue;
    const [lo, hiIso] = bounds(e.start!);
    const t0 = ms(lo), t1 = ms(hiIso) + DAY;
    const parent = e.parent_id ? byId.get(e.parent_id) ?? null : null;
    const own = parent && t0 >= parent.lo && t0 <= parent.hi ? parent : onLine({ lane: e.lane, org: e.org?.id ?? null }, t0);
    dots.push({ e, lo: t0, hi: t1, fuzzy: e.start_precision !== "day", branch: own, viaOrg: !!own && own !== parent });
  }

  // Which dots get a card, and in which row: milestones first, those that had one before the others, then whatever else fits.
  const callouts: { d: Dot; cx: number; r: number; a: number; at: number }[] = [];
  const had = new Map(prev?.cards.map((c) => [c.e.id, { row: c.row, off: c.leader.x - c.left, at: c.at }]));
  const rows: { a: number; b: number; cx: number }[][] = Array.from({ length: maxRows }, () => []);
  // A short span drawn as a branch is in the running with the dots, and so is what matters as much inside it.
  const trips = new Map<Dot, Branch>(branches.filter((b) => short.has(b.e.id)).map((b) => [{ e: b.e, lo: b.lo, hi: b.hi, fuzzy: false, branch: b }, b]));
  // An event inside a short span that matters more only gets the room everything else has left, even if it had a card before.
  const known = new Map(events.map((e) => [e.id, e]));
  const minor = (e: EventSummary) => {
    const seen = new Set([e.id]);
    for (let p = known.get(e.parent_id ?? ""); p && !seen.has(p.id); p = known.get(p.parent_id ?? "")) {
      if (short.has(p.id) && p.importance > e.importance) return true;
      seen.add(p.id);
    }
    return false;
  };
  const tier = (d: Dot) => (minor(d.e) ? 4 : d.e.importance >= MILESTONE && (!d.branch || d.viaOrg || short.has(d.branch.e.id)) ? 0 : 2) + (had.has(d.e.id) ? 0 : 1);
  const priority = (d: Dot) => -d.e.importance * 10 + (LANE_PRIORITY[d.e.lane] ?? 9);
  const sorted = [...trips.keys(), ...dots].map((d) => ({ d, tier: tier(d) }))
    .sort((p, q) => p.tier - q.tier || priority(p.d) - priority(q.d) || p.d.lo - q.d.lo).map((s) => s.d);
  /** The moment a card's leader points at, or null when that is not between `left` and `right`. For a branch it is the middle; when
   *  that is out of view, where its leader was; or else the middle of the part in view, clear of its curves where it can be. */
  const anchor = (d: Dot, left: number, right: number): number | null => {
    const mid = (d.lo + d.hi) / 2, b = trips.get(d), edge = b ? 8 : 0;
    const inside = (t: number) => x(t) >= left + edge && x(t) <= right - edge;
    if (inside(mid)) return mid;
    if (!b) return null;
    const was = had.get(d.e.id)?.at;
    if (was !== undefined && was > d.lo && was < d.hi && inside(was)) return was;
    const part = (from: number, to: number) => {
      const l = Math.max(from, left + edge), r = Math.min(to, right - edge);
      return r >= l ? w0 + ((l + r) / 2 / W) * span : null;
    };
    return part(Math.max(x(b.lo) + 18, x(b.loHi)), Math.min(x(b.hi) - 18, x(b.hiLo))) ?? part(x(b.lo), x(b.hi));
  };
  // Cards on screen first, exactly as with no pad; then those past the edges.
  const place = (d: Dot, left: number, right: number, at: number) => {
    const cx = x(at);
    const free = (r: number, a: number) => !rows.slice(0, r).some((row) => row.some((c) => cx > c.a - 3 && cx < c.b + 3))
      && !rows[r].some((c) => a < c.b + 8 && a + cw > c.a - 8) && !rows.slice(r + 1).some((row) => row.some((c) => c.cx > a - 3 && c.cx < a + cw + 3));
    const put = (r: number, a: number) => { rows[r].push({ a, b: a + cw, cx }); callouts.push({ d, cx, r, a, at }); };
    const was = had.get(d.e.id);
    if (was && was.row < maxRows) {
      const a = cx - was.off;
      const inView = Math.min(a + cw, right) - Math.max(a, left);
      if (inView >= cw * 0.6 && free(was.row, a)) return put(was.row, a);
    }
    const offsets = [cw / 2, 16, cw - 16, 8, cw - 8];
    for (let r = 0; r < maxRows; r++) {
      for (const off of offsets) {
        const a = clamp(cx - off, left + 4, right - cw - 4);
        if (cx < a + 3 || cx > a + cw - 3) continue;
        if (free(r, a)) return put(r, a);
      }
    }
  };
  const beyond: Dot[] = [];
  for (const d of sorted) {
    const at = anchor(d, 0, W);
    if (at === null) beyond.push(d);
    else place(d, 0, W, at);
  }
  if (pad) for (const d of beyond) { const at = anchor(d, -pad, W + pad); if (at !== null) place(d, -pad, W + pad, at); }
  // Only the middle of something long in view: the most important of those gets the card, pointing at the part on screen.
  if (!callouts.some((c) => Math.min(c.a + cw, W) - Math.max(c.a, 0) >= cw * 0.4)) {
    const carded = new Set(callouts.map((c) => c.d.e.id));
    const seen = branches.filter((b) => x(b.hi) > 0 && x(b.lo) < W && !carded.has(b.e.id)).sort((p, q) => q.e.importance - p.e.importance || p.track - q.track);
    for (const b of seen) {
      const lo = Math.max(b.lo, w0), hi = Math.min(b.hi, w1), was = had.get(b.e.id)?.at;
      const n = callouts.length;
      place({ e: b.e, lo, hi, fuzzy: false, branch: b }, 0, W, was !== undefined && was > lo && was < hi ? was : (lo + hi) / 2);
      if (callouts.length > n) break;
    }
  }

  // Vertical layout: branches above the trunk, cards below it.
  const nTracks = layout.tracks;
  const below = 28 + maxRows * rowH;
  // The trunk stays at one height whatever is in view, unless many lines need it lower.
  let trunkY = Math.max(AXIS_H + 60, Math.min(H - below, Math.max(H / 2, AXIS_H + 30 + nTracks * TRACK_GAP)));
  const fits = (g: number, y: number) => nTracks * g <= y - AXIS_H - 22;
  if (prev && panned && prev.trunkY <= Math.max(H - below, AXIS_H + 60) && fits(MIN_TRACK_GAP, prev.trunkY)) trunkY = prev.trunkY;
  let gap = clamp((trunkY - AXIS_H - 22) / Math.max(nTracks, 1), MIN_TRACK_GAP, MAX_TRACK_GAP);
  if (prev && panned && fits(prev.gap, trunkY)) gap = prev.gap;
  const trackY = (k: number) => trunkY - (k + 1) * gap;

  const shape = (b: Branch, xs: number, xe: number) => {
    const width = xe - xs;
    const bend = Math.min(18, gap * 0.9);
    const forkW = b.chainIn ? 0 : Math.min(Math.max(bend, x(b.loHi) - xs), width * 0.45);
    const mergeW = b.ongoing || b.next ? 0 : Math.min(Math.max(bend, xe - x(b.hiLo)), width * 0.45);
    return { width, forkW, mergeW, bodyStart: xs + forkW, bodyEnd: b.ongoing ? xNow : xe - mergeW };
  };
  const gapsPx = (e: EventSummary, from: number, to: number): [number, number][] => {
    const sp = e.spans;
    if (!sp || sp.length < 2) return [];
    const out: [number, number][] = [];
    for (let i = 0; i + 1 < sp.length; i++) {
      const a = sp[i].end;
      if (!a) continue;
      const lo = Math.max(x(endOf(a)), from), hi = Math.min(x(startOf(sp[i + 1].start)), to);
      if (hi > lo) out.push([lo, hi]);
    }
    return out;
  };

  // A label may run past its branch's end, up to the next branch on the same track.
  const room = new Map<Branch, number>();
  const perTrack = new Map<number, Branch[]>();
  for (const b of branches) perTrack.set(b.track, [...(perTrack.get(b.track) ?? []), b]);
  for (const list of perTrack.values()) {
    list.sort((p, q) => p.lo - q.lo);
    list.forEach((b, i) => room.set(b, i + 1 < list.length ? x(list[i + 1].lo) - 10 : b.ongoing ? xNow - 24 : x(b.lo) < W - 60 ? W - 4 : W + pad - 4));
  }
  const curves = branches.map((b) => {
    const xs = x(b.lo), xe = b.next ? x(b.next.lo) : x(b.hi);
    const sh = shape(b, xs, xe);
    const iv: [number, number][] = [];
    if (!b.chainIn) iv.push([xs, sh.bodyStart]);
    if (sh.mergeW) iv.push([sh.bodyEnd, xe]);
    return { b, iv };
  });
  const tagged = new Set<Branch>();
  const seenLine = new Set<Line>();
  for (const b of [...branches].sort((p, q) => p.lo - q.lo)) {
    const xs = x(b.lo), xe = b.next ? x(b.next.lo) : x(b.hi);
    if (!b.line.name || seenLine.has(b.line) || xe < 0 || xs > W) continue;
    seenLine.add(b.line);
    tagged.add(b);
  }
  if (pad) for (const b of branches) if (b.line.name && !seenLine.has(b.line)) { seenLine.add(b.line); tagged.add(b); }

  // Zoomed far in, a branch can run for a million pixels: only the part in reach is drawn.
  const reachL = -60 - pad, reachR = W + 60 + pad;
  const near = (v: number) => clamp(v, reachL, reachR);
  const reaches = (a: number, z: number) => z >= reachL && a <= reachR;
  const wasLabel = new Map(panned ? prev?.branches.map((b) => [b.e.id, b.label?.at]) : []);

  const out: SceneBranch[] = [];
  for (const b of [...branches].sort((p, q) => q.track - p.track)) {
    const xs = x(b.lo), xe = b.next ? x(b.next.lo) : x(b.hi);
    if (!((b.ongoing ? xNow : xe) >= -40 - pad && xs <= W + 40 + pad)) continue;
    const y = trackY(b.track);
    const { width, forkW, mergeW, bodyEnd } = shape(b, xs, xe);
    const bodyStart = xs + forkW;
    const curveList: string[] = [];
    if (!b.chainIn && reaches(xs, bodyStart)) { const m = xs + forkW / 2; curveList.push(`M${r1(xs)} ${r1(trunkY)}C${r1(m)} ${r1(trunkY)} ${r1(m)} ${r1(y)} ${r1(bodyStart)} ${r1(y)}`); }
    const gaps = gapsPx(b.e, bodyStart, bodyEnd);
    const solid: string[] = [];
    let at = near(bodyStart);
    const end = near(bodyEnd);
    for (const [ga, gb] of gaps) { if (near(ga) > at) solid.push(`M${r1(at)} ${r1(y)}H${r1(near(ga))}`); at = Math.max(at, near(gb)); }
    if (end > at || !solid.length) solid.push(`M${r1(at)} ${r1(y)}H${r1(Math.max(at, end))}`);
    if (mergeW && reaches(bodyEnd, xe)) { const m = xe - mergeW / 2; curveList.push(`M${r1(bodyEnd)} ${r1(y)}C${r1(m)} ${r1(y)} ${r1(m)} ${r1(trunkY)} ${r1(xe)} ${r1(trunkY)}`); }
    const hit = `${!b.chainIn && reaches(xs, bodyStart) ? `M${r1(xs)} ${r1(trunkY)}L${r1(bodyStart)} ${r1(y)}` : `M${r1(near(bodyStart))} ${r1(y)}`}H${r1(mergeW && reaches(bodyEnd, xe) ? bodyEnd : end)}${mergeW && reaches(bodyEnd, xe) ? `L${r1(xe)} ${r1(trunkY)}` : ""}`;
    const joint = b.prev && width >= 36 && xs - x(b.prev.lo) >= 36 ? { x: r1(xs), y: r1(y) } : null;

    // The label runs along the branch, clear of the fork and merge curves of branches above it.
    let label: SceneBranch["label"] = null;
    if (gap >= 11) {
      const crossed = curves.filter((c) => c.b.track > b.track).flatMap((c) => c.iv);
      const small = gap < 16;
      const size = small ? 10 : 12, weight = b.e.importance >= 8 ? 600 : 450;
      const first = Math.max(bodyStart + (b.chainIn ? 7 : 4), bodyEnd < 20 ? 6 - pad : 6);
      // a name on screen stays where it is along its branch
      const was = wasLabel.get(b.e.id), wasX = was === undefined ? first : x(was);
      const lx0 = wasX > first && wasX < W * 0.4 ? wasX : first;
      let rx = Math.min(room.get(b)!, b.ongoing ? xNow - 24 : Infinity);
      const tag = b.line.name && tagged.has(b) ? `${b.line.name} · ` : "";
      const full = plain(b.e.title);
      const want = Math.min(measure(tag + full, size, weight), 110);
      const runs: [number, number][] = [];
      let from = lx0;
      for (const [a, z] of [...crossed, [rx + 1, rx + 1] as [number, number]].sort((p, q) => p[0] - q[0])) {
        if (z < from) continue;
        const to = Math.min(a - 3, rx);
        if (to > from && from < bodyEnd - 12) runs.push([from, to]);
        from = Math.max(from, z + 3);
        if (from > rx) break;
      }
      const best = runs.find(([f, t]) => t - f >= want) ?? runs.reduce<[number, number]>((m, g) => (g[1] - g[0] > m[1] - m[0] ? g : m), [lx0, lx0]);
      const clear = best[1] - best[0] >= Math.min(want, 70);
      const run: [number, number] = clear || narrow ? best : [lx0, rx];
      const stub = clear || narrow ? 8 : 16;
      let lx: number;
      [lx, rx] = run;
      const text = rx > lx ? fit(measure, tag + full, rx - lx, size, weight) : "";
      const ty = r1(y - (small ? 3 : 5));
      if (text && (text === tag + full || text.length >= stub)) {
        const cut = Math.min(tag.length, text.length);
        label = { x: r1(lx), y: ty, tag: text.slice(0, cut), text: text.slice(cut), small, weight, at: w0 + (lx / W) * span };
      } else if (tag && rx > lx) {
        const name = fit(measure, b.line.name!, rx - lx, 10.5, 700);
        if (name) label = { x: r1(lx), y: ty, tag: name, text: "", small, weight: 700, at: w0 + (lx / W) * span };
      }
    }
    out.push({
      e: b.e, variant: b.line.variant % VARIANTS, ongoing: b.ongoing, planned: planned(b.e), curves: curveList, body: solid.join(""),
      gaps: gaps.filter(([ga, gb]) => reaches(ga, gb)).map(([ga, gb]) => `M${r1(near(ga))} ${r1(y)}H${r1(near(gb))}`).join(""), hit, joint, label,
    });
  }

  const labeled = new Set(callouts.map((c) => c.d));
  const sceneCards: SceneCard[] = callouts.map((c) => {
    const top = trunkY + 20 + c.r * rowH;
    return { e: c.d.e, left: r1(c.a), top: Math.round(top), row: c.r, at: c.at, date: shortDate(c.d.e), leader: { x: r1(c.cx), y1: r1(c.d.branch ? trackY(c.d.branch.track) + 7 : trunkY + 7), y2: top } };
  });
  const sceneDots: SceneDot[] = [];
  for (const d of [...dots].sort((p, q) => Number(labeled.has(p)) - Number(labeled.has(q)))) {
    const y = d.branch ? trackY(d.branch.track) : trunkY;
    const cx = x((d.lo + d.hi) / 2);
    if (cx < -20 - pad || cx > W + 20 + pad) continue;
    const prominent = labeled.has(d);
    const r = !prominent ? 3.5 : d.e.importance >= 8 ? 6.5 : d.e.importance >= 5 ? 5.5 : 4.5;
    const xa = x(d.lo), xb = x(d.hi);
    sceneDots.push({
      e: d.e, cx: r1(cx), y: r1(y), r, fuzzy: d.fuzzy, prominent, planned: planned(d.e),
      band: prominent && d.fuzzy && xb - xa > 2 * r + 2 ? { x: r1(xa), w: r1(xb - xa) } : null,
    });
  }

  const xb = x(birth);
  return {
    trunkY: r1(trunkY),
    trunk: { x0: r1(Math.max(xb, -10 - pad)), x1: r1(Math.min(xNow, W + 10 + pad)), root: r1(xb) },
    nowX: xNow > -50 - pad && xNow < W + 50 + pad ? r1(xNow) : null,
    fadeTo: r1(xNow),
    fadeFrom: r1(xNow - clamp((xNow - xb) * 0.08, 36, 140)),
    ticks: axisTicks(w0 - (span * pad) / W, w1 + (span * pad) / W, W + 2 * pad, x),
    branches: out,
    dots: sceneDots,
    cards: sceneCards,
    card: { w: cw, h: ch },
    gap,
    lines: new Map(layout.lines.map((l) => [l.key, l.track0])),
  };
}
