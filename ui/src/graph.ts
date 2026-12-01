// The life as one line, drawn like a git graph. A trunk runs from birth and fades
// out at today. Single events are dots on it, with a short description in a box
// below. Anything with a span forks off the trunk above it and merges back when it
// ends; an ongoing one fades out at today, like the trunk. Back-to-back spans in
// the same lane (one home after another, one job after the next) stay on one
// branch, joined by a node, instead of merging and forking again.
//
// Imprecise dates show in the shape: a fork or merge known only to the month or
// year bends gently across that whole window, and a point known only to the month
// or year is a ring.
//
// To keep it calm, only the dots that get a card are full size; the rest are
// small and quiet until hovered. Cards go to the most important events that
// fit: zoomed out, only milestones (importance 7 and up); zoomed in to a decade
// or so, any event. Homes, bands and travel are thin, faded
// branches so the main story stands out. Spans shorter than a sliver of the view are
// dots too, so zoomed out only the long stretches of life branch off.
import { bounds } from "./dates.js";
import type { EventSummary } from "./api.js";
import { escapeHtml, plain } from "./markdown.js";
import { laneOrder } from "./lanes.js";
import { branchAt, layoutLines, lineKey, type LaneSpan, type Line, type Placed } from "./graph-layout.js";

const DAY = 86_400_000;
const YEAR = 365.25 * DAY;
const MIN_SPAN = 60 * DAY;
const MAX_SPAN = 150 * YEAR;
const CHAIN_GAP = 62 * DAY; // same-lane spans this close stay on one branch
const AXIS_H = 30;
const TRACK_GAP = 24;
const MIN_TRACK_GAP = 12;
const CARD_W = 184;
const CARD_H = 102;
const ROW_H = CARD_H + 14;
const CARD_ROWS = 2;
const MILESTONE = 7; // zoomed out, only events this important get a card
const ANY_CARD_SPAN = 12 * YEAR; // closer than this, any event can have a card
const MIN_BRANCH_PX = 16; // shorter spans are drawn as dots
const LANE_PRIORITY: Record<string, number> = {
  life: 0, relationship: 1, career: 2, education: 3, home: 4, band: 5, travel: 6, other: 7,
};
// Homes, bands and travel are thin and faded, and split by org only once zoomed in.
const MINOR_LANES = new Set(["home", "band", "travel"]);
// Subtle per-line variations of a lane's color, so the lines of one lane stay apart.
const VARIANTS = [
  (v: string) => `var(${v})`,
  (v: string) => `color-mix(in srgb, var(${v}) 78%, var(--ink))`,
  (v: string) => `color-mix(in srgb, var(${v}) 68%, var(--surface))`,
  (v: string) => `color-mix(in srgb, var(${v}) 62%, var(--ink))`,
  (v: string) => `color-mix(in srgb, var(${v}) 50%, var(--surface))`,
];
const lineColor = (lane: string, variant: number) => VARIANTS[variant % VARIANTS.length](`--lane-${lane}`);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export interface GraphOptions {
  onSelect(id: string): void;
  onRangeChange(): void;
  describeDates(e: EventSummary): string;
}

interface Branch {
  e: EventSummary;
  lo: number; loHi: number; // start window
  hiLo: number; hi: number; // end window (both = now when ongoing)
  ongoing: boolean;
  track: number;
  chainIn: boolean;
  prev: Branch | null;
  next: Branch | null;
  line: Line;
  placed: Placed<LaneSpan & { e: EventSummary }>;
}

interface Dot { e: EventSummary; lo: number; hi: number; fuzzy: boolean; branch: Branch | null; viaOrg?: boolean }

/**
 * Styling goes in a data attribute and is applied through the CSS object model after the markup is set.
 * The hosted site's content security policy (style-src 'self') drops inline style="" attributes, which is
 * what left every card at the top left and every branch without its color; style properties set from script are allowed.
 */
const css = (decls: string) => `data-css="${escapeHtml(decls)}"`;
function applyCss(root: Element) {
  for (const el of root.querySelectorAll<HTMLElement | SVGElement>("[data-css]")) {
    for (const decl of el.dataset.css!.split(";")) {
      const i = decl.indexOf(":");
      if (i > 0) el.style.setProperty(decl.slice(0, i).trim(), decl.slice(i + 1).trim());
    }
    el.removeAttribute("data-css");
  }
}

const ms = (iso: string) => new Date(`${iso}T00:00:00`).getTime();
const startOf = (iso: string) => ms(bounds(iso)[0]);
const endOf = (iso: string) => ms(bounds(iso)[1]) + DAY;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const r1 = (v: number) => Math.round(v * 10) / 10;

export class LifeGraph {
  private svg: SVGSVGElement;
  private tip: HTMLDivElement;
  private empty!: HTMLDivElement;
  private cards: HTMLDivElement;
  private events: EventSummary[] = [];
  private birth: number;
  private w0: number;
  private w1: number;
  private selected: string | null = null;
  private frame = 0;
  private anim = 0;
  private ctx = document.createElement("canvas").getContext("2d")!;
  private widths = new Map<string, number>();
  private font = "system-ui, sans-serif";
  private cw = CARD_W;
  private ch = CARD_H;
  private state: "loading" | "ready" = "loading";

  constructor(private host: HTMLElement, private opts: GraphOptions) {
    host.classList.add("lg");
    host.tabIndex = 0;
    host.innerHTML = `<svg class="lg-svg" role="group" aria-label="Timeline graph. Tab through events; Enter opens one; arrow keys pan, plus and minus zoom."></svg><div class="lg-cards"></div><div class="lg-empty" role="status" hidden></div><div class="lg-tip" hidden></div>`;
    this.empty = host.querySelector(".lg-empty")!;
    this.svg = host.querySelector("svg")!;
    this.tip = host.querySelector(".lg-tip")!;
    this.cards = host.querySelector(".lg-cards")!;
    this.font = getComputedStyle(host).fontFamily || this.font;
    this.birth = Date.now() - 40 * YEAR;
    this.w1 = Date.now();
    this.w0 = this.w1 - 40 * YEAR;
    new ResizeObserver(() => this.redraw()).observe(host);
    this.wireInput();
  }

  // -- public ------------------------------------------------------------------

  setBirth(iso: string | null) {
    if (iso) this.birth = startOf(iso);
    this.redraw();
  }

  setEvents(list: EventSummary[]) {
    this.events = list.filter((e) => e.start);
    this.state = "ready";
    this.redraw();
  }

  /** Loading until the first events arrive (or while a new range loads); ready once they have. */
  setLoading(loading: boolean) {
    this.state = loading ? "loading" : "ready";
    this.redraw();
  }

  setSelection(id: string | null) {
    this.selected = id;
    this.redraw();
  }

  getWindow() {
    return { start: new Date(this.w0), end: new Date(this.w1) };
  }

  setWindow(start: Date, end: Date, animate = false) {
    const [a, b] = this.clampWindow(start.getTime(), end.getTime());
    cancelAnimationFrame(this.anim);
    if (!animate) {
      this.w0 = a;
      this.w1 = b;
      this.changed();
      return;
    }
    const [f0, f1] = [this.w0, this.w1];
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / 420);
      const k = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      this.w0 = f0 + (a - f0) * k;
      this.w1 = f1 + (b - f1) * k;
      this.redraw();
      if (t < 1) this.anim = requestAnimationFrame(step);
      else this.opts.onRangeChange();
    };
    this.anim = requestAnimationFrame(step);
  }

  redraw() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  // -- window --------------------------------------------------------------------

  private clampWindow(a: number, b: number): [number, number] {
    let span = clamp(b - a, MIN_SPAN, MAX_SPAN);
    let mid = (a + b) / 2;
    mid = clamp(mid, this.birth - 10 * YEAR, Date.now() + 10 * YEAR);
    return [mid - span / 2, mid + span / 2];
  }

  private changed() {
    this.redraw();
    this.opts.onRangeChange();
  }

  private zoomAt(px: number, factor: number) {
    const w = this.host.clientWidth || 1;
    const at = this.w0 + (px / w) * (this.w1 - this.w0);
    const [a, b] = this.clampWindow(at - (at - this.w0) * factor, at + (this.w1 - at) * factor);
    cancelAnimationFrame(this.anim);
    this.w0 = a;
    this.w1 = b;
    this.changed();
  }

  private panBy(px: number) {
    const w = this.host.clientWidth || 1;
    const d = (px / w) * (this.w1 - this.w0);
    const [a, b] = this.clampWindow(this.w0 + d, this.w1 + d);
    cancelAnimationFrame(this.anim);
    this.w0 = a;
    this.w1 = b;
    this.changed();
  }

  // -- input ---------------------------------------------------------------------

  private wireInput() {
    const host = this.host;
    host.addEventListener("wheel", (ev) => {
      ev.preventDefault();
      const unit = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? host.clientWidth : 1;
      const dx = ev.deltaX * unit, dy = ev.deltaY * unit;
      const x = ev.clientX - host.getBoundingClientRect().left;
      if (Math.abs(dx) > Math.abs(dy) && !ev.ctrlKey) this.panBy(dx);
      else this.zoomAt(x, Math.exp(dy * (ev.ctrlKey ? 0.01 : 0.0015)));
    }, { passive: false });

    const pointers = new Map<number, { x: number; y: number }>();
    let moved = 0;
    let downTarget: Element | null = null;
    let pinch: { d: number } | null = null;
    host.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      host.setPointerCapture(ev.pointerId);
      pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (pointers.size === 1) {
        moved = 0;
        downTarget = ev.target as Element;
      }
      pinch = null;
      this.hideTip();
    });
    host.addEventListener("pointermove", (ev) => {
      const p = pointers.get(ev.pointerId);
      if (!p) {
        this.hover(ev);
        return;
      }
      const dx = ev.clientX - p.x;
      moved += Math.abs(dx) + Math.abs(ev.clientY - p.y);
      p.x = ev.clientX;
      p.y = ev.clientY;
      if (pointers.size === 1) {
        if (moved > 4) host.classList.add("dragging");
        this.panBy(-dx);
      } else if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const mid = (a.x + b.x) / 2 - host.getBoundingClientRect().left;
        if (pinch && d > 0) this.zoomAt(mid, pinch.d / d);
        pinch = { d };
      }
    });
    const up = (ev: PointerEvent) => {
      if (!pointers.delete(ev.pointerId)) return;
      pinch = null;
      if (pointers.size) return;
      host.classList.remove("dragging");
      if (ev.type === "pointerup" && moved <= 5) {
        const id = downTarget?.closest<SVGElement>("[data-id]")?.dataset.id;
        if (id) this.opts.onSelect(id);
      }
      downTarget = null;
    };
    host.addEventListener("pointerup", up);
    host.addEventListener("pointercancel", up);
    host.addEventListener("pointerleave", () => this.hideTip());

    host.addEventListener("keydown", (ev) => {
      const w = host.clientWidth;
      const target = ev.target as Element;
      const id = target.closest<SVGElement>("[data-id]")?.dataset.id;
      if ((ev.key === "Enter" || ev.key === " ") && id) this.opts.onSelect(id);
      else if (ev.key === "ArrowLeft") this.panBy(-w * 0.15);
      else if (ev.key === "ArrowRight") this.panBy(w * 0.15);
      else if (ev.key === "+" || ev.key === "=") this.zoomAt(w / 2, 1 / 1.5);
      else if (ev.key === "-" || ev.key === "_") this.zoomAt(w / 2, 1.5);
      else return;
      ev.preventDefault();
    });
    host.addEventListener("focusin", (ev) => {
      const el = (ev.target as Element).closest<SVGElement>("[data-id]");
      if (el) this.showTip(el.dataset.id!, el.getBoundingClientRect());
    });
    host.addEventListener("focusout", () => this.hideTip());
  }

  private hover(ev: PointerEvent) {
    const el = (ev.target as Element).closest<SVGElement>("[data-id]");
    if (!el || el.classList.contains("lg-card")) return this.hideTip(); // a card already says it all
    this.showTip(el.dataset.id!, { left: ev.clientX, right: ev.clientX, top: ev.clientY - 6, bottom: ev.clientY + 6 });
  }

  private showTip(id: string, at: { left: number; right: number; top: number; bottom: number }) {
    const e = this.events.find((x) => x.id === id);
    if (!e) return;
    const summary = plain(e.summary ?? "");
    this.tip.innerHTML = `<strong>${escapeHtml(plain(e.title))}</strong>
      <span class="lg-tip-dates">${escapeHtml(this.opts.describeDates(e))}</span>
      ${summary ? `<span>${escapeHtml(summary.length > 220 ? `${summary.slice(0, 219)}…` : summary)}</span>` : ""}`;
    this.tip.hidden = false;
    const box = this.host.getBoundingClientRect();
    const tw = this.tip.offsetWidth, th = this.tip.offsetHeight;
    const x = clamp((at.left + at.right) / 2 - box.left - tw / 2, 6, box.width - tw - 6);
    const above = at.top - box.top - th - 10;
    const y = above > 4 ? above : at.bottom - box.top + 10;
    this.tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  private hideTip() {
    this.tip.hidden = true;
  }

  // -- text ------------------------------------------------------------------------

  private measure(text: string, size: number, weight = 400): number {
    const key = `${weight} ${size} ${text}`;
    let w = this.widths.get(key);
    if (w === undefined) {
      this.ctx.font = `${weight} ${size}px ${this.font}`;
      w = this.ctx.measureText(text).width;
      this.widths.set(key, w);
    }
    return w;
  }

  /** The text, cut with an ellipsis to fit the width, or "" if not even a few letters fit. */
  private fit(text: string, max: number, size: number, weight = 400): string {
    if (this.measure(text, size, weight) <= max) return text;
    let lo = 0, hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.measure(`${text.slice(0, mid).trimEnd()}…`, size, weight) <= max) lo = mid;
      else hi = mid - 1;
    }
    return lo >= 4 ? `${text.slice(0, lo).trimEnd()}…` : "";
  }

  private shortDate(e: EventSummary): string {
    const s = e.start!;
    const fmt = (d: string) => {
      const [y, m, day] = d.split("-");
      if (!m) return y;
      return day ? `${Number(day)} ${MONTHS[Number(m) - 1]} ${y}` : `${MONTHS[Number(m) - 1]} ${y}`;
    };
    if (e.end) return e.end.slice(0, 4) === s.slice(0, 4) && e.end.length > 4 ? `${fmt(s)} – ${fmt(e.end).replace(/ \d{4}$/, "")}` : `${fmt(s)} – ${fmt(e.end)}`;
    return e.ongoing ? `${fmt(s)} – now` : fmt(s);
  }

  // -- layout and drawing --------------------------------------------------------------

  private render() {
    const W = this.host.clientWidth, H = this.host.clientHeight;
    if (!W || !H) return;
    const now = Date.now();
    const span = this.w1 - this.w0;
    const x = (t: number) => ((t - this.w0) / span) * W;
    const xNow = x(now);

    // Branches: spans that are wide enough on screen, or that continue a branch. Each sits on
    // the line of its org within its lane (see graph-layout.ts).
    const dots: Dot[] = [];
    const spans = this.events
      .filter((e) => e.end || e.ongoing)
      .map((e) => {
        // Nothing forks before birth (a home known only to the birth year, say).
        const lo = Math.max(startOf(e.start!), this.birth), loHi = Math.max(endOf(e.start!), lo);
        const hi = e.end ? endOf(e.end) : now, hiLo = e.end ? startOf(e.end) : now;
        return {
          e, id: e.id, lane: e.lane, org: e.org?.id ?? null, orgName: e.org?.name ?? null, importance: e.importance,
          lo, loHi, hiLo: Math.max(hiLo, lo), hi: Math.max(hi, loHi), ongoing: !e.end,
        };
      });
    // A span inside another span (a recording inside a band) sits on its parent's
    // branch as a dot instead of forking off the trunk on its own.
    const spanIds = new Set(spans.map((s) => s.e.id));
    const childSpans = spans.filter((s) => s.e.parent_id && spanIds.has(s.e.parent_id));
    const lanesOrder = laneOrder();
    const rank = (l: string) => { const i = lanesOrder.indexOf(l); return i < 0 ? 99 : i; };
    // Minor lanes get one thin line while zoomed out; zoomed in they split by org like the rest.
    const splitLane = (l: string) => !MINOR_LANES.has(l) || span < ANY_CARD_SPAN;
    const layout = layoutLines(spans.filter((s) => !childSpans.includes(s)), {
      x, split: splitLane, laneRank: rank, chainGap: CHAIN_GAP, minPx: Math.max(MIN_BRANCH_PX, W * 0.03),
      visible: (a, b) => b >= this.w0 - span * 0.05 && a <= this.w1 + span * 0.05,
    });
    const branches: Branch[] = layout.placed.map((p) => ({
      e: p.span.e, lo: p.span.lo, loHi: p.span.loHi, hiLo: p.span.hiLo, hi: p.span.hi, ongoing: p.span.ongoing,
      track: p.track, chainIn: p.chainIn, prev: null, next: null, line: p.line, placed: p,
    }));
    const ofPlaced = new Map(branches.map((b) => [b.placed, b]));
    for (const b of branches) { b.prev = b.placed.prev ? ofPlaced.get(b.placed.prev) ?? null : null; b.next = b.placed.next ? ofPlaced.get(b.placed.next) ?? null : null; }
    for (const s of layout.dots) dots.push({ e: s.e, lo: s.lo, hi: s.hi, fuzzy: false, branch: this.onLine(layout.placed, ofPlaced, s, s.lo, splitLane), viaOrg: true });
    const byId = new Map(branches.map((b) => [b.e.id, b]));
    for (const s of childSpans) {
      const parent = byId.get(s.e.parent_id!) ?? null;
      dots.push({ e: s.e, lo: s.lo, hi: s.hi, fuzzy: s.e.start_precision !== "day", branch: parent && s.lo >= parent.lo && s.lo <= parent.hi ? parent : null });
    }
    for (const e of this.events) {
      if (e.end || e.ongoing) continue;
      const [lo, hiIso] = bounds(e.start!);
      const t0 = ms(lo), t1 = ms(hiIso) + DAY;
      const parent = e.parent_id ? byId.get(e.parent_id) ?? null : null;
      const own = parent && t0 >= parent.lo && t0 <= parent.hi ? parent
        : this.onLine(layout.placed, ofPlaced, { lane: e.lane, org: e.org?.id ?? null }, t0, splitLane);
      dots.push({ e, lo: t0, hi: t1, fuzzy: e.start_precision !== "day", branch: own, viaOrg: !!own && own !== parent });
    }

    // Which dots get a card, and in how many rows. Cards sit under the trunk, so the room they need is known first.
    const narrow = W < 560;
    this.cw = narrow ? 150 : CARD_W;
    const described = this.events.some((e) => e.summary && !e.end && !e.ongoing);
    this.ch = described ? (narrow ? 92 : CARD_H) : 72;
    const rowH = this.ch + 14;
    const maxRows = clamp(Math.floor((H - AXIS_H - 80) / rowH), 1, CARD_ROWS);
    const callouts: { d: Dot; cx: number; r: number; a: number }[] = [];
    const rows: { a: number; b: number; cx: number }[][] = Array.from({ length: maxRows }, () => []);
    const priority = (d: Dot) => -d.e.importance * 10 + (LANE_PRIORITY[d.e.lane] ?? 9);
    const anyCard = span < ANY_CARD_SPAN;
    const milestone = (d: Dot) => d.e.importance >= MILESTONE;
    const sorted = [...dots].filter((d) => (!d.branch || d.viaOrg) && (anyCard || milestone(d))).sort((p, q) => priority(p) - priority(q) || p.lo - q.lo);
    for (const d of sorted) {
      const cx = x((d.lo + d.hi) / 2);
      if (cx < 0 || cx > W) continue;
      const w = this.cw;
      // Centered under the dot if it fits, else shifted so the leader meets the card near an end.
      const offsets = [w / 2, 16, w - 16, 8, w - 8];
      place: for (let r = 0; r < maxRows; r++) {
        if (rows.slice(0, r).some((row) => row.some((o) => cx > o.a - 3 && cx < o.b + 3))) break; // leader through a box above
        for (const off of offsets) {
          const a = clamp(cx - off, 4, W - w - 4), bnd = a + w;
          if (cx < a + 3 || cx > bnd - 3) continue;
          const clash = rows[r].some((o) => a < o.b + 8 && bnd > o.a - 8)
            || rows.slice(r + 1).some((row) => row.some((o) => o.cx > a - 3 && o.cx < bnd + 3)); // box over a leader below
          if (clash) continue;
          rows[r].push({ a, b: bnd, cx });
          callouts.push({ d, cx, r, a });
          break place;
        }
      }
    }
    const usedRows = callouts.reduce((m, c) => Math.max(m, c.r + 1), 0);

    // Vertical layout: branches above the trunk, cards below it, only as much room below as the cards in view need.
    const nTracks = layout.tracks;
    const below = usedRows ? 28 + usedRows * rowH : 26;
    let gap = TRACK_GAP;
    if (nTracks) gap = clamp((H - below - AXIS_H - 40) / nTracks, MIN_TRACK_GAP, 36);
    let trunkY = Math.min(AXIS_H + 30 + nTracks * gap, H - below);
    trunkY = Math.max(trunkY, AXIS_H + 60);
    if (nTracks) gap = Math.max(MIN_TRACK_GAP, Math.min(gap, (trunkY - AXIS_H - 22) / nTracks));
    const trackY = (k: number) => trunkY - (k + 1) * gap;
    const out: string[] = [];

    // Axis and grid.
    const fade = clamp((xNow - x(this.birth)) * 0.08, 36, 140);
    const fades: [string, string][] = [["trunk", "var(--trunk)"]];
    for (const l of new Set(this.events.map((e) => e.lane))) for (let v = 0; v < VARIANTS.length; v++) fades.push([`${l}-${v}`, lineColor(l, v)]);
    out.push(`<defs>${fades.map(([id, c]) => `
      <linearGradient id="lg-fade-${id}" gradientUnits="userSpaceOnUse" x1="${r1(xNow - fade)}" y1="0" x2="${r1(xNow)}" y2="0">
        <stop offset="0" ${css(`stop-color:${c}`)}/>
        <stop offset="1" ${css(`stop-color:${c};stop-opacity:0`)}/>
      </linearGradient>`).join("")}</defs>`);
    out.push(this.axis(W, H, x));
    if (xNow > -50 && xNow < W + 50) {
      out.push(`<line class="lg-now" x1="${r1(xNow)}" x2="${r1(xNow)}" y1="${AXIS_H}" y2="${H}"/>`,
        `<text class="lg-now-label" x="${r1(xNow) - 4}" y="${AXIS_H + 12}" text-anchor="end">today</text>`);
    }

    // Trunk.
    const xb = x(this.birth);
    out.push(`<path class="lg-trunk" d="M${r1(Math.max(xb, -10))} ${trunkY}H${r1(Math.min(xNow, W + 10))}" ${css("stroke:url(#lg-fade-trunk)")}/>`,
      `<circle class="lg-root" cx="${r1(xb)}" cy="${trunkY}" r="4.5"/>`);

    // A label may run past its branch's end, up to the next branch on the same track.
    const room = new Map<Branch, number>();
    const perTrack = new Map<number, Branch[]>();
    for (const b of branches) perTrack.set(b.track, [...(perTrack.get(b.track) ?? []), b]);
    for (const list of perTrack.values()) {
      list.sort((p, q) => p.lo - q.lo);
      list.forEach((b, i) => room.set(b, i + 1 < list.length ? x(list[i + 1].lo) - 10 : b.ongoing ? xNow - 24 : W - 4));
    }
    // The fork and merge curves of a branch cross every track below it: labels there keep clear of them.
    const curves = branches.map((b) => {
      const xs = x(b.lo), xe = b.next ? x(b.next.lo) : x(b.hi);
      const sh = this.shape(b, xs, xe, xNow, x, gap);
      const iv: [number, number][] = [];
      if (!b.chainIn) iv.push([xs, sh.bodyStart]);
      if (sh.mergeW) iv.push([sh.bodyEnd, xe]);
      return { b, iv };
    });
    // The org's name leads the first branch of its line that shows, once.
    const tagged = new Set<Branch>();
    const seenLine = new Set<Line>();
    for (const b of [...branches].sort((p, q) => p.lo - q.lo)) {
      const xs = x(b.lo), xe = b.next ? x(b.next.lo) : x(b.hi);
      if (!b.line.name || seenLine.has(b.line) || xe < 0 || xs > W) continue;
      seenLine.add(b.line);
      tagged.add(b);
    }

    // Branches, outermost first so inner ones draw over their crossings.
    const visible = (a: number, b: number) => b >= -40 && a <= W + 40;
    for (const b of [...branches].sort((p, q) => q.track - p.track)) {
      const xs = x(b.lo);
      const xe = b.next ? x(b.next.lo) : x(b.hi);
      if (!visible(xs, b.ongoing ? xNow : xe)) continue;
      const crossed = curves.filter((c) => c.b.track > b.track).flatMap((c) => c.iv);
      out.push(this.branch(b, W, xs, xe, trackY(b.track), trunkY, xNow, x, gap, room.get(b)!, crossed, tagged.has(b)));
    }

    // Dots on the trunk (and on their parent branch), then cards for those on the trunk.
    const cards: string[] = [];
    for (const c of callouts) {
      const top = trunkY + 20 + c.r * rowH;
      out.push(`<line class="lg-leader${c.d.e.id === this.selected ? " selected" : ""}" x1="${r1(c.cx)}" x2="${r1(c.cx)}" y1="${r1(c.d.branch ? trackY(c.d.branch.track) + 7 : trunkY + 7)}" y2="${top}"/>`);
      cards.push(this.card(c.d, c.a, top));
    }
    this.cards.innerHTML = cards.join("");
    applyCss(this.cards);
    const labeled = new Set(callouts.map((c) => c.d));
    // Quiet dots first, so the described ones sit on top.
    for (const d of [...dots].sort((p, q) => Number(labeled.has(p)) - Number(labeled.has(q)))) {
      const y = d.branch ? trackY(d.branch.track) : trunkY;
      const cx = x((d.lo + d.hi) / 2);
      if (cx < -20 || cx > W + 20) continue;
      out.push(this.dot(d, x(d.lo), x(d.hi), cx, y, labeled.has(d) || d.e.id === this.selected));
    }

    this.svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    this.svg.setAttribute("width", String(W));
    this.svg.setAttribute("height", String(H));
    this.svg.innerHTML = out.join("");
    applyCss(this.svg);
    const none = !this.events.length;
    this.empty.hidden = !none;
    this.empty.dataset.state = this.state;
    if (none) {
      this.empty.innerHTML = this.state === "loading"
        ? `<span class="lg-spinner" aria-hidden="true"></span> Loading the timeline…`
        : `<strong>Nothing in view</strong><span>Zoom out, pan, or loosen the lane and detail filters.</span>`;
    }
  }

  private axis(W: number, H: number, x: (t: number) => number): string {
    const pxPerYear = (W / (this.w1 - this.w0)) * YEAR;
    const out: string[] = [];
    const tick = (t: number, label: string, major: boolean) => {
      const tx = r1(x(t));
      if (major) out.push(`<line class="lg-grid" x1="${tx}" x2="${tx}" y1="${AXIS_H - 6}" y2="${H}"/>`);
      if (label) out.push(`<text class="lg-tick${major ? " major" : ""}" x="${tx + 4}" y="${AXIS_H - 12}">${label}</text>`);
    };
    const first = new Date(this.w0), last = new Date(this.w1);
    const yearStep = [1, 2, 5, 10, 20, 50].find((s) => s * pxPerYear >= 64);
    if (yearStep) {
      for (let y = Math.floor(first.getFullYear() / yearStep) * yearStep; y <= last.getFullYear(); y += yearStep) {
        tick(new Date(y, 0, 1).getTime(), String(y), y % (yearStep * 5) === 0 || yearStep >= 10);
      }
    } else {
      const step = [1, 2, 3, 6].find((s) => (s * pxPerYear) / 12 >= 52) ?? 1;
      for (let d = new Date(first.getFullYear(), Math.floor(first.getMonth() / step) * step, 1); d <= last; d = new Date(d.getFullYear(), d.getMonth() + step, 1)) {
        const jan = d.getMonth() === 0;
        tick(d.getTime(), jan ? String(d.getFullYear()) : MONTHS[d.getMonth()], jan);
      }
    }
    return `<g class="lg-axis">${out.join("")}</g>`;
  }

  private attrs(e: EventSummary, extra: string, style = "") {
    const cls = [extra, `lane-${e.lane}`, `level-${e.level}`];
    if (e.id === this.selected) cls.push("selected");
    if (e.start && startOf(e.start) > Date.now()) cls.push("planned"); // still to come: drawn dashed
    return `class="${cls.join(" ")}" data-id="${escapeHtml(e.id)}"${style ? ` ${css(style)}` : ""} tabindex="0" role="button" aria-label="${escapeHtml(`${plain(e.title)}, ${this.opts.describeDates(e)}`)}"`;
  }

  /** The stretches between the pieces of an event that happens in pieces, in pixels, clipped to the straight body of its branch. */
  private gapsPx(e: EventSummary, x: (t: number) => number, from: number, to: number): [number, number][] {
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
  }

  /** Where a branch bends: its fork and merge curves, and the straight body between them. */
  private shape(b: Branch, xs: number, xe: number, xNow: number, x: (t: number) => number, gap: number) {
    const width = xe - xs;
    const bend = Math.min(18, gap * 0.9);
    const forkW = b.chainIn ? 0 : Math.min(Math.max(bend, x(b.loHi) - xs), width * 0.45);
    const mergeW = b.ongoing || b.next ? 0 : Math.min(Math.max(bend, xe - x(b.hiLo)), width * 0.45);
    return { width, forkW, mergeW, bodyStart: xs + forkW, bodyEnd: b.ongoing ? xNow : xe - mergeW };
  }

  private branch(b: Branch, W: number, xs: number, xe: number, y: number, trunkY: number, xNow: number, x: (t: number) => number, gap: number, limit: number, crossed: [number, number][], tagHere: boolean): string {
    const { width, forkW, mergeW, bodyEnd } = this.shape(b, xs, xe, xNow, x, gap);
    const parts: string[] = [];
    const bodyStart = xs + forkW;
    if (!b.chainIn) {
      const m = xs + forkW / 2;
      parts.push(`<path class="lg-curve" d="M${r1(xs)} ${trunkY}C${r1(m)} ${trunkY} ${r1(m)} ${r1(y)} ${r1(bodyStart)} ${r1(y)}"/>`);
    }
    // An event in pieces: the body is solid over each piece and dotted across the time in between.
    const gaps = this.gapsPx(b.e, x, bodyStart, bodyEnd);
    const solid: string[] = [];
    let at = bodyStart;
    for (const [ga, gb] of gaps) { if (ga > at) solid.push(`M${r1(at)} ${r1(y)}H${r1(ga)}`); at = gb; }
    if (bodyEnd > at || !solid.length) solid.push(`M${r1(at)} ${r1(y)}H${r1(Math.max(at, bodyEnd))}`);
    parts.push(`<path class="lg-body" d="${solid.join("")}"${b.ongoing ? ` ${css(`stroke:url(#lg-fade-${b.e.lane}-${b.line.variant % VARIANTS.length})`)}` : ""}/>`);
    if (gaps.length) parts.push(`<path class="lg-gap" d="${gaps.map(([ga, gb]) => `M${r1(ga)} ${r1(y)}H${r1(gb)}`).join("")}"/>`);
    if (mergeW) {
      const m = xe - mergeW / 2;
      parts.push(`<path class="lg-curve" d="M${r1(bodyEnd)} ${r1(y)}C${r1(m)} ${r1(y)} ${r1(m)} ${trunkY} ${r1(xe)} ${trunkY}"/>`);
    }
    const hit = `M${r1(xs)} ${b.chainIn ? r1(y) : trunkY}${b.chainIn ? "" : `L${r1(bodyStart)} ${r1(y)}`}H${r1(bodyEnd)}${mergeW ? `L${r1(xe)} ${trunkY}` : ""}`;
    parts.push(`<path class="lg-hit" d="${hit}"/>`);
    // A node where one span hands over to the next, only when both have room to show it.
    if (b.prev && width >= 36 && xs - x(b.prev.lo) >= 36) parts.push(`<circle class="lg-joint" cx="${r1(xs)}" cy="${r1(y)}" r="3"/>`);

    // Label along the branch, kept on screen while the branch is, and clear of the fork and merge curves of branches above it
    // (they cross this line). Crowded lines get a smaller label.
    if (gap >= 11) {
      const small = gap < 16;
      const size = small ? 10 : 12, weight = b.e.importance >= 8 ? 600 : 450;
      const lx0 = Math.max(bodyStart + (b.chainIn ? 7 : 4), 6);
      let lx = lx0;
      let rx = Math.min(limit, b.ongoing ? xNow - 24 : Infinity);
      // The first stretch of the label's run, clear of the curves, that holds the label or most of it (else the widest).
      const tag = b.line.name && tagHere ? `${b.line.name} \u00b7 ` : "";
      const full = plain(b.e.title);
      const want = Math.min(this.measure(tag + full, size, weight), 110);
      const gaps: [number, number][] = [];
      let from = lx0;
      for (const [a, z] of [...crossed, [rx + 1, rx + 1] as [number, number]].sort((p, q) => p[0] - q[0])) {
        if (z < from) continue;
        const to = Math.min(a - 3, rx);
        if (to > from && from < bodyEnd - 12) gaps.push([from, to]); // a label starts on its own branch
        from = Math.max(from, z + 3);
        if (from > rx) break;
      }
      const best = gaps.find(([f, t]) => t - f >= want) ?? gaps.reduce<[number, number]>((m, g) => (g[1] - g[0] > m[1] - m[0] ? g : m), [lx0, lx0]);
      // No clear stretch worth a label: run it through the curves rather than lose it (the halo keeps it readable).
      const clear = best[1] - best[0] >= Math.min(want, 70);
      // On a phone a label through the curves is clutter: a short one in the clear, or none.
      const run: [number, number] = clear || W < 560 ? best : [lx0, rx];
      const stub = clear || W < 560 ? 8 : 16;
      [lx, rx] = run;
      const text = rx > lx ? this.fit(tag + full, rx - lx, size, weight) : "";
      const ty = r1(y - (small ? 3 : 5));
      // A stub like "Stud…" is noise: show the whole title or a good part of it.
      if (text && (text === tag + full || text.length >= stub)) {
        const cut = Math.min(tag.length, text.length);
        const head = cut ? `<tspan class="lg-org">${escapeHtml(text.slice(0, cut))}</tspan>` : "";
        parts.push(`<text class="lg-label${small ? " sm" : ""}" x="${r1(lx)}" y="${ty}" font-weight="${weight}">${head}${escapeHtml(text.slice(cut))}</text>`);
      } else if (tag && rx > lx) {
        // No room for the title: the org's name alone still says whose line this is.
        const name = this.fit(b.line.name!, rx - lx, 10.5, 700);
        if (name) parts.push(`<text class="lg-label${small ? " sm" : ""}" x="${r1(lx)}" y="${ty}"><tspan class="lg-org">${escapeHtml(name)}</tspan></text>`);
      }
    }
    return `<g ${this.attrs(b.e, "lg-branch", `--lane:${lineColor(b.e.lane, b.line.variant)}`)}>${parts.join("")}</g>`;
  }

  /** The branch on the same line (lane, org) that covers time t: where a dot linked to that org sits. */
  private onLine(placed: Placed<any>[], of: Map<Placed<any>, Branch>, s: { lane: string; org: string | null }, t: number, split: (l: string) => boolean): Branch | null {
    if (!s.org) return null;
    const p = branchAt(placed, lineKey(s.lane, s.org, split(s.lane)), t);
    return p ? of.get(p) ?? null : null;
  }

  private dot(d: Dot, xa: number, xb: number, cx: number, y: number, prominent: boolean): string {
    const r = !prominent ? 3.5 : d.e.importance >= 8 ? 6.5 : d.e.importance >= 5 ? 5.5 : 4.5;
    const band = prominent && d.fuzzy && xb - xa > 2 * r + 2
      ? `<rect class="lg-window" x="${r1(xa)}" y="${r1(y - 5)}" width="${r1(xb - xa)}" height="10" rx="5"/>` : "";
    return `<g ${this.attrs(d.e, `lg-dot${d.fuzzy ? " fuzzy" : ""}${prominent ? "" : " quiet"}`)}>${band}
      <circle class="lg-hit" cx="${r1(cx)}" cy="${r1(y)}" r="${r + 6}"/>
      <circle class="lg-ring" cx="${r1(cx)}" cy="${r1(y)}" r="${r + 4}"/>
      <circle class="lg-mark" cx="${r1(cx)}" cy="${r1(y)}" r="${d.fuzzy ? r - 1 : r}"/></g>`;
  }

  /** A fixed-width card: title (two lines at most), date, and the start of the summary. */
  private card(d: Dot, left: number, top: number): string {
    const summary = plain(d.e.summary ?? "");
    return `<div ${this.attrs(d.e, "lg-card")} ${css(`left:${Math.round(left)}px;top:${Math.round(top)}px;width:${this.cw}px;height:${this.ch}px`)}>
      <div class="lg-card-title">${escapeHtml(plain(d.e.title))}</div>
      <div class="lg-card-date">${escapeHtml(this.shortDate(d.e))}</div>
      ${summary ? `<div class="lg-card-summary">${escapeHtml(summary)}</div>` : ""}</div>`;
  }
}
