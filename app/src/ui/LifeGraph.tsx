// The timeline graph, drawn with react-native-svg from core/graph-scene.ts. It is drawn a little past its edges, and a drag or pinch
// slides that drawing (core/graph-slide.ts); it is drawn again when it comes to rest or the drawing runs out. Drag to pan, and a
// swipe glides on and slows down like any page; pinch (two fingers) or the mouse wheel to zoom; on the web, arrow keys pan and + and - zoom while it has focus. A dot, branch or card opens its event.
import { Fragment, createContext, memo, startTransition, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { ActivityIndicator, Animated, PanResponder, PixelRatio, Platform, Pressable, StyleSheet, Text, View, type GestureResponderEvent, type LayoutChangeEvent } from "react-native";
import Svg, { Circle, Defs, G, Line as SvgLine, LinearGradient, Path, Rect, Stop } from "react-native-svg";
import { laneLook } from "../core/lanes";
import { AXIS_H, VARIANTS, buildScene, clampWindow, estimate, type Measure, type Scene } from "../core/graph-scene";
import { DECELERATION, flingSpeed, glideCurve, nearestDot, needsDrawing, onGrid, sameWin, slideTo, stepsFrom, type Moved, type Win } from "../core/graph-slide";
import { graphTiles, type Tile } from "../core/graph-tiles";
import { MAX_OVERLAY_ROWS, OVERLAY_PAD, centerOf, nearestMark, overlayRowHeight, overlayScene, type OverlayMark, type OverlayScene } from "../core/overlay-scene";
import { describeDates, plain, type EventSummary, type LaneDef, type OverlayEvent, type OverlayLane } from "../core/shared";
import { Thumb } from "./Picture";
import { useReducedMotion } from "./motion";
import { radius, size, useTheme, type Theme } from "./theme";

/** Mix two #rrggbb colors: `p` of the first. */
function mix(a: string, b: string, p: number): string {
  const n = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  if (!/^#[0-9a-f]{6}$/i.test(a) || !/^#[0-9a-f]{6}$/i.test(b)) return a;
  const [x, y] = [n(a), n(b)];
  return `#${x.map((v, i) => Math.round(v * p + y[i] * (1 - p)).toString(16).padStart(2, "0")).join("")}`;
}
/** Subtle variations of a lane's color, so the lines of one lane stay apart (as the current app's graph). */
const variantColor = (base: string, v: number, t: Theme) =>
  [base, mix(base, t.ink, 0.78), mix(base, t.surface, 0.68), mix(base, t.ink, 0.62), mix(base, t.surface, 0.5)][v % VARIANTS];

/** Text widths from a canvas on the web; an estimate elsewhere. */
function useMeasure(): Measure {
  return useMemo(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return estimate;
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) return estimate;
    const cache = new Map<string, number>();
    return (text, px, weight) => {
      const key = `${weight} ${px} ${text}`;
      let w = cache.get(key);
      if (w === undefined) { ctx.font = `${weight} ${px}px system-ui, sans-serif`; w = ctx.measureText(text).width; cache.set(key, w); }
      return w;
    };
  }, []);
}

const MINOR = new Set(["home", "band", "travel"]);

export interface GraphProps {
  events: EventSummary[];
  lanes: LaneDef[];
  birth: number;
  w0: number;
  w1: number;
  loading: boolean;
  /** Events in view are left out because their lanes are turned off. */
  lanesHidden?: boolean;
  /** Pan or zoom: the window is now [a, b], kept near the life (clampWindow). Called when a move settles, not at every step of it. */
  onWindow(a: number, b: number, /** a glide is on its way through it */ glides?: boolean): void;
  /** A swipe has set off, and will come to rest on [a, b] if it is left alone. */
  onGlide?(a: number, b: number): void;
  onSelect(id: string): void;
  /** Lanes laid over the graph from elsewhere (ext().overlays): drawn read-only in their own rows under it. */
  overlays?: { lanes: OverlayLane[]; events: OverlayEvent[] };
}

type Tipped = Pick<EventSummary, "title" | "summary" | "start" | "start_precision" | "end" | "end_precision" | "ongoing">;
type Tip = { e: Tipped; x: number; y: number; note?: string; mark?: OverlayMark };
const dates = (e: Tipped) => describeDates(e as EventSummary);
const label = (e: EventSummary) => `${plain(e.title)}, ${describeDates(e)}`;

export function LifeGraph({ events: latest, lanes, birth, w0, w1, loading, lanesHidden, onWindow, onGlide, onSelect, overlays }: GraphProps) {
  const t = useTheme();
  const reduce = useReducedMotion();
  const measure = useMeasure();
  const [box, setBox] = useState({ W: 0, H: 0 });
  const now = Date.now();
  const laneOrder = useMemo(() => lanes.filter((l) => !l.hidden).map((l) => l.key), [lanes]);
  // The overlay rows take the bottom of the box; the person's own graph keeps the rest.
  const overlayRows = Math.min(MAX_OVERLAY_ROWS, (overlays?.lanes ?? []).filter((l) => l.added && l.shown).length);
  const band = overlayRows ? OVERLAY_PAD + overlayRows * overlayRowHeight(overlayRows) : 0;
  const H = Math.max(0, box.H - band);
  // A whole box on either side: a drag seldom runs out of drawing, and making one holds up the finger for a moment.
  // Events that come in under a finger wait for it to lift, for the same reason; a drawing made anyway takes them along.
  const down = useRef(false);
  const [, lifted] = useState(0);
  const held = useRef({ events: latest, w0, w1 });
  // (A glide takes them: it can come to years not loaded when it began.)
  const glide = useRef<{ on: SlideNow; at(shift: number): void } | null>(null);
  const events = down.current && !glide.current && held.current.w0 === w0 && held.current.w1 === w1 ? held.current.events : latest;
  const mine = useRef<{ w: Win; pad: number }[]>([]); // windows asked for from here and not yet drawn; any other new one came from outside
  const isMine = (w: Win) => mine.current.some((m) => sameWin(m.w, w));
  const drawn = useRef<{ scene: Scene; w0: number; w1: number; W: number; H: number; laneOrder: string[]; pad: number } | null>(null); // what is on screen
  // How far the drawing reaches past the box. A whole box on either side: a drag seldom runs out of drawing, and making one holds up the
  // finger for a moment. That of a glide has all it passes.
  const kept = drawn.current;
  const pad = Math.max(box.W * REACH, mine.current.findLast((m) => sameWin(m.w, [w0, w1]))?.pad ?? (kept && kept.W === box.W && sameWin([kept.w0, kept.w1], [w0, w1]) ? kept.pad : 0));
  const scene = useMemo(() => {
    if (!box.W || !H) return null;
    // Moved by hand, or more events came in: the new drawing keeps to the one on screen. Fit and the like start afresh.
    const was = drawn.current;
    const prev = was && was.W === box.W && was.H === H && was.laneOrder === laneOrder && (isMine([w0, w1]) || sameWin([was.w0, was.w1], [w0, w1])) ? was : undefined;
    return buildScene({ events, birth, w0, w1, W: box.W, H, now, laneOrder, measure, pad, prev });
  },
    // `now` moves every render; the scene only needs a fresh one when its inputs change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [events, birth, w0, w1, box.W, H, laneOrder, measure, pad]);
  const over = useMemo(() => (overlays && band && box.W ? overlayScene({ lanes: overlays.lanes, events: overlays.events, w0, w1, W: box.W, top: H, now, measure, pad }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [overlays, band, box.W, H, w0, w1, measure, pad]);

  const host = useRef<ComponentRef<typeof View>>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  useEffect(() => setTip(null), [w0, w1]); // what it points at has moved

  // `live` is the window under the finger. The drawing on screen was made for [w0, w1]. It is laid down, still,
  // where that window falls in `slide.base`, and the whole is slid from there to `live`. So a new drawing takes the old one's place in
  // one step, wherever the finger is by then: the slide goes on untouched. Only a move from outside, or a long way, sets a new base.
  const live = useRef<Win>([w0, w1]);
  const asked = useRef<Win>([w0, w1]);
  const committed = useRef<Win>([w0, w1]); // the window of the drawing on screen
  const lastSlide = useRef<SlideNow | null>(null);
  const slide = useMemo((): SlideNow => {
    const own = isMine([w0, w1]), last = lastSlide.current;
    if (own && last && last.W === box.W && (glide.current || sameBase(slideTo([w0, w1], last.base, box.W), box.W))) return last;
    if (!own) live.current = [w0, w1];
    const base: Win = [w0, w1], s = slideTo(base, live.current, box.W);
    const scale = new Animated.Value(s.scale);
    return { base, W: box.W, shift: new Animated.Value(s.shift), scale, unscale: Animated.divide(1, scale), last: s.scale };
  }, [w0, w1, box.W]);
  const shown = useRef({ w0, w1, W: box.W, pad, birth, slide, onWindow, onGlide });
  // On a phone the system moves the views itself from here on, so a drawing being made never holds up the finger. (There is no
  // call that only says so; an animation of no length does.)
  useLayoutEffect(() => {
    if (Platform.OS === "web") return;
    for (const [v, to] of [[slide.shift, slideTo(slide.base, live.current, box.W).shift], [slide.scale, slideTo(slide.base, live.current, box.W).scale]] as const)
      Animated.timing(v, { toValue: to, duration: 0, useNativeDriver: true }).start();
  }, [slide]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    shown.current = { w0, w1, W: box.W, pad, birth, slide, onWindow, onGlide };
    lastSlide.current = slide;
    held.current = { events, w0, w1 };
    drawn.current = scene && { scene, w0, w1, W: box.W, H, laneOrder, pad };
    // Rendered again with the window it had (more events, say) says nothing about the ones asked for and still being drawn.
    const w: Win = [w0, w1], moved = w0 !== committed.current[0] || w1 !== committed.current[1];
    committed.current = w;
    if (sameWin(w, asked.current)) mine.current = [];
    else if (moved && !isMine(w)) { halt(); mine.current = []; asked.current = w; } // moved from outside (Fit, say)
    follow(); // the finger may have moved on while this was being drawn
  });
  const place = () => {
    const { W, slide: v } = shown.current;
    const s = slideTo(v.base, live.current, W);
    v.shift.setValue(s.shift);
    // words and cards each follow the scale: left alone in a plain drag
    if (v.last !== s.scale) { v.last = s.scale; v.scale.setValue(s.scale); }
  };
  /** The window `px` further along a glide. */
  const further = (px: number): Win => {
    const [a, b] = live.current, d = (px / (shown.current.W || 1)) * (b - a);
    return clampWindow(a - d, b - d, shown.current.birth, Date.now());
  };
  /** Asks for the drawing of the live window. For a glide with `far` pixels to go: of the window halfway, reaching past both ends. */
  const settle = (far = 0) => {
    const { W, slide: on } = shown.current;
    const to = far ? further(far / 2) : live.current;
    const next = Platform.OS === "web" || !W ? to : onGrid(to, on.base, W);
    if (sameWin(next, asked.current)) return;
    asked.current = next;
    mine.current.push({ w: next, pad: far ? W + Math.abs(far) / 2 : 0 });
    shown.current.onWindow(next[0], next[1], !!far);
  };
  /** Slides the drawing to the live window, and has the next one made (without holding up the finger) when this one runs out. */
  function follow() {
    const { w0: a, w1: b, W, pad: room } = shown.current;
    if (!W) return;
    if (!glide.current) place(); // a glide moves itself
    if (mine.current.length) return;
    if (!glide.current && needsDrawing(slideTo([a, b], live.current, W), W, room)) startTransition(() => settle());
  }
  const go = (a: number, b: number) => { live.current = clampWindow(a, b, shown.current.birth, Date.now()); };
  const zoomAt = (px: number, factor: number) => {
    const [a, b] = live.current;
    const at = a + (px / (shown.current.W || 1)) * (b - a);
    go(at - (at - a) * factor, at + (b - at) * factor);
  };
  const panBy = (px: number) => {
    const [a, b] = live.current;
    const d = (px / (shown.current.W || 1)) * (b - a);
    go(a + d, b + d);
  };
  // `left`, `top`: the graph's corner on the page, so the point between two fingers is found whatever child they touch
  // (a touch's locationX is relative to the dot or card under it, not the graph).
  const gesture = useRef({ x: 0, pinch: 0, left: 0, top: 0 });
  const findLeft = () => host.current?.measure((_x, _y, _w, _h, pageX, pageY) => { if (Number.isFinite(pageX)) Object.assign(gesture.current, { left: pageX, top: pageY }); });
  const rest = () => { down.current = false; settle(); lifted((n) => n + 1); };
  // A swipe carries on after the finger lifts and slows down, at the rate of React Native's scroll views.
  // While it does, the graph counts as held (`down`), so nothing is drawn that a drag would have put off.
  const stopGlide = () => {
    const g = glide.current;
    if (!g) return false;
    glide.current = null;
    // Where it really was is known a moment later on a phone; a finger that has moved on by then keeps what it added.
    g.on.shift.stopAnimation((shift) => {
      if (shown.current.slide !== g.on) return; // moved from outside meanwhile
      g.at(shift);
      place();
      if (!down.current) settle();
    });
    return true;
  };
  const halt = () => { if (stopGlide()) { down.current = false; lifted((n) => n + 1); } };
  useEffect(() => () => { const g = glide.current; glide.current = null; g?.on.shift.stopAnimation(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const coast = (velocity: number) => {
    const { W, slide: on } = shown.current, from = live.current, span = from[1] - from[0];
    const to = further(velocity / (1 - DECELERATION));
    const { distance, duration, easing } = glideCurve(velocity, ((from[0] - to[0]) / span) * W);
    if (!duration) return rest();
    const start = slideTo(on.base, from, W).shift;
    let was = 0;
    const at = (value: number) => {
      const step = value - start - was;
      was += step;
      if (step) panBy(-step);
    };
    const me = { on, at };
    glide.current = me;
    shown.current.onGlide?.(...further(distance));
    // What it passes that is not drawn yet is drawn at once: done piece by piece, each piece would hold it up.
    const { w0: a, w1: b, pad: room } = shown.current, end = slideTo([a, b], further(distance), W);
    if (mine.current.length || Math.abs(end.scale - 1) > 1e-3 || Math.abs(end.shift) > room) startTransition(() => settle(distance));
    // On a phone the system runs it, so that a drawing being made does not hold it up: here it is only followed.
    const listener = on.shift.addListener(({ value }) => { if (glide.current === me) { at(value); follow(); } });
    Animated.timing(on.shift, { toValue: start + distance, duration, easing, useNativeDriver: Platform.OS !== "web" }).start(() => {
      on.shift.removeListener(listener);
      if (glide.current !== me) return; // stopped
      glide.current = null;
      at(start + distance);
      rest();
    });
  };
  const moves = useRef<Moved[]>([]);
  const liftedAt = useRef(-Infinity);
  const lift = (velocity = 0) => { liftedAt.current = Date.now(); gesture.current.pinch = 0; moves.current = []; if (velocity) coast(velocity); else rest(); };
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    // A finger put down on a gliding graph stops it, and opens nothing.
    onStartShouldSetPanResponderCapture: () => stopGlide(),
    // Capture: a drag that starts on a dot or card still pans (a tap still opens it).
    onMoveShouldSetPanResponderCapture: (_e, g) => Math.abs(g.dx) + Math.abs(g.dy) > 4 || g.numberActiveTouches === 2,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => { stopGlide(); down.current = true; moves.current = []; gesture.current.x = 0; gesture.current.pinch = 0; findLeft(); setTip(null); },
    onPanResponderMove: (e, g) => {
      // Two fingers move the window with the point between them and zoom about it. `x` follows along, so lifting one
      // finger carries on as a drag from where the pinch left off, with no jump.
      panBy(-(g.dx - gesture.current.x));
      gesture.current.x = g.dx;
      const touches = e.nativeEvent.touches;
      if (touches && touches.length >= 2) {
        const [p, q] = touches;
        const d = Math.hypot(p.pageX - q.pageX, p.pageY - q.pageY);
        const mid = (p.pageX + q.pageX) / 2 - gesture.current.left;
        if (gesture.current.pinch && d > 0) zoomAt(mid, gesture.current.pinch / d);
        gesture.current.pinch = d;
        moves.current = []; // a pinch does not throw the graph
      } else {
        gesture.current.pinch = 0;
        moves.current = [...moves.current.slice(-19), { t: e.nativeEvent.timestamp, x: g.dx }];
      }
      follow();
    },
    onPanResponderRelease: (e) => lift(flingSpeed(moves.current, e.nativeEvent.timestamp, shown.current.W)),
    onPanResponderTerminate: () => lift(),
  }), []); // eslint-disable-line react-hooks/exhaustive-deps

  // The web's wheel (and trackpad pinch, which arrives as a wheel with ctrl) and keys.
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const el = host.current as unknown as HTMLElement | null;
    if (!el) return;
    let still: ReturnType<typeof setTimeout> | undefined;
    const wheel = (ev: WheelEvent) => {
      ev.preventDefault();
      halt();
      const unit = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? el.clientWidth : 1;
      const dx = ev.deltaX * unit, dy = ev.deltaY * unit;
      const px = ev.clientX - el.getBoundingClientRect().left;
      if (Math.abs(dx) > Math.abs(dy) && !ev.ctrlKey) panBy(dx);
      else zoomAt(px, Math.exp(dy * (ev.ctrlKey ? 0.01 : 0.0015)));
      setTip(null);
      follow();
      clearTimeout(still);
      still = setTimeout(() => settle(), 100); // the wheel has no "lifted": it is over when it has been still a moment
    };
    const key = (ev: KeyboardEvent) => {
      const W = el.clientWidth;
      if (["ArrowLeft", "ArrowRight", "+", "=", "-", "_"].includes(ev.key)) halt();
      if (ev.key === "ArrowLeft") panBy(-W * 0.15);
      else if (ev.key === "ArrowRight") panBy(W * 0.15);
      else if (ev.key === "+" || ev.key === "=") zoomAt(W / 2, 1 / 1.5);
      else if (ev.key === "-" || ev.key === "_") zoomAt(W / 2, 1.5);
      else return;
      ev.preventDefault();
      setTip(null);
      settle();
    };
    // Touches belong to the graph: without this a phone's browser zooms or scrolls the whole page on a pinch or drag.
    el.style.touchAction = "none";
    // touch-action alone is not enough on an iPhone: Safari may still zoom the page, above all when a finger lands just off
    // the graph. So while any finger is on the graph, two-finger moves and Safari's own gesture events are cancelled for
    // the whole document (one finger is left alone, so taps still open a dot or card).
    let held = false;
    const touchStart = (ev: TouchEvent) => {
      const onGraph = Array.from(ev.touches).some((x) => x.target instanceof Node && el.contains(x.target));
      held = ev.touches.length === 1 ? onGraph : held || onGraph; // a first finger starts a new gesture
      if (held && ev.touches.length >= 2) ev.preventDefault();
    };
    const touchMove = (ev: TouchEvent) => { if (held && ev.touches.length >= 2) ev.preventDefault(); };
    const touchEnd = (ev: TouchEvent) => { if (ev.touches.length === 0) held = false; };
    const safariGesture = (ev: Event) => { if (held) ev.preventDefault(); };
    const doc: [string, EventListener][] = [["touchstart", touchStart as EventListener], ["touchmove", touchMove as EventListener],
      ["touchend", touchEnd as EventListener], ["touchcancel", touchEnd as EventListener], ["gesturestart", safariGesture], ["gesturechange", safariGesture]];
    for (const [type, fn] of doc) document.addEventListener(type, fn, { passive: false });
    // The click a browser sends after a drag, or after a tap that stopped a glide, is not a press on the card under it.
    // (PanResponder means to stop it with onClickCapture, which react-native-web's View does not pass on.)
    const click = (ev: MouseEvent) => { if (Date.now() - liftedAt.current < 250) { ev.stopPropagation(); ev.preventDefault(); } };
    el.addEventListener("click", click, true);
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("keydown", key);
    return () => {
      clearTimeout(still);
      el.removeEventListener("click", click, true); el.removeEventListener("wheel", wheel); el.removeEventListener("keydown", key);
      for (const [type, fn] of doc) document.removeEventListener(type, fn);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setBox({ W: Math.round(width), H: Math.round(height) });
    findLeft();
  };
  // Stable, so the drawing is not made again when only these change.
  const select = useRef(onSelect);
  select.current = onSelect;
  const open = useCallback((id: string) => select.current(id), []);
  const touched = useCallback((ev: GestureResponderEvent) => ({ x: ev.nativeEvent.pageX - gesture.current.left, y: ev.nativeEvent.pageY - gesture.current.top }), []);
  const clear = useCallback(() => setTip(null), []);
  // On the web, pointing at a dot or branch shows what it is (a card already says it all).
  const point = useCallback((e: Tipped, ev: { clientX: number; clientY: number }) => {
    const r = (host.current as unknown as HTMLElement | null)?.getBoundingClientRect();
    if (r) setTip({ e, x: ev.clientX - r.left, y: ev.clientY - r.top });
  }, []);
  // An overlay row answers anywhere along it with the event nearest the finger or pointer.
  const markAt = (row: OverlayScene["rows"][number], x: number): Tip | null => {
    const m = over && nearestMark(over.marks, row.id, x);
    return m ? { e: m.e, x: Math.min(Math.max(centerOf(m), 0), box.W), y: row.top, note: m.e.label ?? undefined, mark: m } : null;
  };
  const pointRow = (row: OverlayScene["rows"][number]) => (Platform.OS !== "web" ? {} : {
    onMouseMove: (ev: { clientX: number }) => {
      const r = (host.current as unknown as HTMLElement | null)?.getBoundingClientRect();
      const next = r ? markAt(row, ev.clientX - r.left) : null;
      setTip((was) => (was?.mark && was.mark === next?.mark ? was : next));
    },
    onMouseLeave: () => setTip(null),
  });

  const laid = slideTo([w0, w1], slide.base, box.W);
  return (
    <View ref={host} onLayout={onLayout} {...responder.panHandlers} focusable aria-label="Timeline graph. Drag to pan; pinch, the wheel, or plus and minus to zoom; arrow keys pan."
      style={[styles.host, { backgroundColor: t.page }]}>
      {over ? <View style={[styles.band, { height: over.height, backgroundColor: t.surface, borderTopColor: t.grid }]} /> : null}
      <OnSlide.Provider value={<>
        {scene ? <Drawing scene={scene} over={over} W={box.W} H={box.H} pad={pad} unscale={slide.unscale} shift={laid.shift} scale={laid.scale} steps={Math.round(stepsFrom(slide.base, [w0, w1], box.W || 1))} lanes={lanes} t={t} place={touched} onOpen={open} onPoint={point} onBare={clear} /> : null}
        {tip?.mark ? <View style={[styles.picked, { left: box.W / 2 + laid.scale * (centerOf(tip.mark) - box.W / 2) + laid.shift - 6, top: tip.mark.y - 6, borderColor: t.page, backgroundColor: t.accent }]} /> : null}
      </>}><Sliding slide={slide} /></OnSlide.Provider>
      {over?.rows.map((r) => (
        <Pressable key={r.id} role="button" aria-label={`${r.label}: tap an event to see what it was`} style={[styles.row, { top: r.top, height: over.rowH }]}
          onPress={(ev) => { const next = markAt(r, touched(ev).x); setTip((was) => (Platform.OS !== "web" && was?.mark && was.mark === next?.mark ? null : next)); }}
          {...(pointRow(r) as object)}>
          <Text numberOfLines={1} style={[styles.rowLabel, { color: t.ink2, backgroundColor: t.surface }]}><Text style={{ color: r.color ?? t.muted }}>● </Text>{r.label}</Text>
        </Pressable>
      ))}
      {tip ? (
        <Pressable role="tooltip" onPress={clear} style={[styles.tip, { pointerEvents: Platform.OS === "web" ? "none" : "auto", left: clampTip(tip.x - 130, box.W - 266), backgroundColor: t.raised, borderColor: t.grid },
          tip.mark ? { bottom: box.H - tip.y + 4 } : { top: tip.y > 120 ? tip.y - 96 : tip.y + 16 }]}>
          <Text style={{ color: t.ink, fontWeight: "600", fontSize: size.small }}>{plain(tip.e.title)}</Text>
          <Text style={{ color: t.muted, fontSize: 12 }}>{dates(tip.e)}{tip.note ? ` · ${tip.note}` : ""}</Text>
          {tip.e.summary ? <Text numberOfLines={3} style={{ color: t.ink2, fontSize: 12 }}>{plain(tip.e.summary)}</Text> : null}
        </Pressable>
      ) : null}
      {scene && !events.length && !down.current ? (
        <View role="status" style={styles.empty} pointerEvents="none">
          {loading ? (
            <>{reduce ? null : <ActivityIndicator size="large" color={t.accent} />}<Text style={{ color: t.ink, fontWeight: "600" }}>Loading the timeline…</Text></>
          ) : (
            <><Text style={{ color: t.ink, fontWeight: "600" }}>Nothing in view</Text><Text style={{ color: t.muted }}>{lanesHidden ? "The lanes with events here are hidden." : "Zoom out, pan, or show everything."}</Text></>
          )}
        </View>
      ) : null}
    </View>
  );
}

/** How many boxes a drawing reaches past each side. On a phone, further than the hardest swipe goes with its drag, so that it passes over what is there
 *  already: it is put up bit by bit while nothing moves (`useUnrolled`). */
const REACH = Platform.OS === "web" ? 1 : 4.6;

type SlideNow = { base: Win; W: number; shift: Animated.Value; scale: Animated.Value; unscale: Animated.AnimatedInterpolation<number>; last: number };
/** Whether a drawing can still be laid in this base: not so far off or so much wider that the numbers grow coarse. */
const sameBase = (s: { shift: number; scale: number }, W: number) => Math.abs(s.shift) < W * 30 && s.scale < 12 && s.scale > 1 / 12;

/** The part that moves under the finger. What lies on it comes by context, so that a new drawing does not render this again: that
 *  would put it back to where the finger was when the drawing was begun. */
const OnSlide = createContext<ReactNode>(null);
const SlideContent = () => useContext(OnSlide);
const Sliding = memo(function Sliding({ slide }: { slide: SlideNow }) {
  return (
    <Animated.View style={[StyleSheet.absoluteFill, { pointerEvents: "box-none", transform: [{ translateX: slide.shift }, { scaleX: slide.scale }] }]}>
      <SlideContent />
    </Animated.View>
  );
});

interface DrawingProps {
  scene: Scene; over: OverlayScene | null; W: number; H: number; pad: number; lanes: LaneDef[]; t: Theme;
  /** One over how far the drawing is stretched: undoes it for what must keep its shape. */
  unscale: Animated.AnimatedInterpolation<number>;
  /** Where the drawing is laid (see `slide`): the lines are moved there as one, and what lies over them is placed there, so that
   *  what was there already need not be made again. */
  shift: number; scale: number;
  /** The same in whole pixels of the drawing, for the strips a phone's lines are painted in. */
  steps: number;
  /** Where a touch is in the box. */
  place(ev: GestureResponderEvent): { x: number; y: number };
  onOpen(id: string): void;
  onPoint(e: Tipped, ev: { clientX: number; clientY: number }): void;
  onBare(): void;
}

/** The graph itself, reaching `pad` past the box on both sides. Made again only when what it shows changes, never for a move. */
const Drawing = memo(function Drawing({ scene, over, W, H, pad, unscale, shift, scale, steps, lanes, t, place, onOpen, onPoint, onBare }: DrawingProps) {
  const color = (lane: string, v = 0) => variantColor(laneLook(lanes, lane, t).color, v, t);
  const hover = (e: Tipped) => (Platform.OS !== "web" ? {} : { onMouseEnter: (ev: { clientX: number; clientY: number }) => onPoint(e, ev), onMouseLeave: onBare });
  // only a line still going on fades out at today
  const fades = new Map([["trunk", t.trunk], ...scene.branches.filter((b) => b.ongoing).map((b): [string, string] => [`${b.e.lane}-${b.variant}`, color(b.e.lane, b.variant)])]);
  const from = -pad, to = W + pad;
  const at = (x: number) => W / 2 + scale * (x - W / 2) + shift;
  const dot = (key: string, x: number, y: number, r: number, fill: string, ring = fill, ringW = 0, dashed = false) => <Dot key={key} unscale={unscale} x={at(x)} y={y} r={r} fill={fill} ring={ring} ringW={ringW} dashed={dashed} />;
  // The same function every time, as a strip that is kept keeps the one it was given.
  const dots = useRef(scene.dots);
  useLayoutEffect(() => { dots.current = scene.dots; });
  const press = useCallback((ev: GestureResponderEvent) => {
    const { x, y } = place(ev);
    const hit = nearestDot(dots.current, x, y);
    if (hit) onOpen(hit.e.id);
    else onBare();
  }, [place, onOpen, onBare]);
  const strip = PixelRatio.roundToNearestPixel(W / 2); // whole pixels of the screen, so that no seam shows
  const tiles = useMemo(() => (Platform.OS === "web" ? [] : graphTiles({ scene, over, H, shift: steps, from, to, w: strip,
    look: { trunk: t.trunk, grid: t.grid, axis: t.axis, accent: t.accent, page: t.page, muted: t.muted, lane: (k, v = 0) => variantColor(laneLook(lanes, k, t).color, v, t), minor: (lane) => MINOR.has(lane) } })),
  [scene, over, H, steps, from, to, strip, t, lanes]);
  const seen = useUnrolled(from + steps, to + steps, W, steps, scale, unscale);
  /** Whether what lies at `x` is put up yet. */
  const up = (x: number) => x + steps >= seen[0] && x + steps <= seen[1];
  return (
    <>
      {Platform.OS !== "web" ? (
        // A tap near a dot opens it: hundreds of them would be too many views to lay out and touch-test.
        <View style={[StyleSheet.absoluteFill, { pointerEvents: "box-none", transform: [{ translateX: (scale - 1) * (W / 2) }, { scaleX: scale }] }]}>
          <Pressable accessible={false} onPress={press} style={{ position: "absolute", left: from + steps, top: 0, width: W + 2 * pad, height: H }} />
          {tiles.filter((s) => s.x < seen[1] && s.x + s.w > seen[0]).map((s) => <Strip key={s.x / s.w} tile={s} H={H} onOpen={onOpen} onPress={press} />)}
        </View>
      ) : (
        <View style={[StyleSheet.absoluteFill, { pointerEvents: "box-none", transform: [{ translateX: shift }, { scaleX: scale }] }]}>
        <View style={{ position: "absolute", left: from, top: 0, width: W + 2 * pad, height: H }}>
        <Svg width={W + 2 * pad} height={H} viewBox={`${from} 0 ${W + 2 * pad} ${H}`}>
          <Defs>
            {[...fades].map(([id, c]) => (
              <LinearGradient key={id} id={`fade-${id}`} gradientUnits="userSpaceOnUse" x1={scene.fadeFrom} y1={0} x2={scene.fadeTo} y2={0}>
                <Stop offset="0" stopColor={c} stopOpacity={1} />
                <Stop offset="1" stopColor={c} stopOpacity={0} />
              </LinearGradient>
            ))}
          </Defs>
          <G>
            {scene.ticks.map((k) => (
              <G key={`${k.x}-${k.label}`}>
                {k.major ? <SvgLine x1={k.x} x2={k.x} y1={AXIS_H - 6} y2={H} stroke={t.grid} strokeWidth={1} /> : null}
              </G>
            ))}
          </G>
          {scene.nowX !== null ? (
            <G>
              <SvgLine x1={scene.nowX} x2={scene.nowX} y1={AXIS_H} y2={H} stroke={t.accent} strokeWidth={1} strokeDasharray="3 3" />
            </G>
          ) : null}
          <Path d={`M${scene.trunk.x0} ${scene.trunkY}H${scene.trunk.x1}`} stroke="url(#fade-trunk)" strokeWidth={3} strokeLinecap="round" fill="none" />
          {scene.branches.map((b) => {
            const c = color(b.e.lane, b.variant);
            const minor = MINOR.has(b.e.lane);
            const w = minor ? 1.5 : b.e.importance >= 8 ? 3 : 2.25;
            const op = minor ? 0.6 : 1;
            const dash = b.planned ? "5 4" : undefined;
            return (
              <G key={b.e.id} onPress={() => onOpen(b.e.id)} aria-label={label(b.e)} {...(hover(b.e) as object)}>
                {b.curves.map((d, i) => <Path key={i} d={d} stroke={c} strokeWidth={w} opacity={op} fill="none" strokeDasharray={dash} />)}
                <Path d={b.body} stroke={b.ongoing ? `url(#fade-${b.e.lane}-${b.variant})` : c} strokeWidth={w} opacity={op} fill="none" strokeLinecap="round" strokeDasharray={dash} />
                {b.gaps ? <Path d={b.gaps} stroke={c} strokeWidth={w} opacity={op * 0.8} fill="none" strokeDasharray="1 4" strokeLinecap="round" /> : null}
                <Path d={b.hit} stroke="transparent" strokeWidth={14} fill="none" />
              </G>
            );
          })}
          {scene.cards.map((k) => <SvgLine key={`l-${k.e.id}`} x1={k.leader.x} x2={k.leader.x} y1={k.leader.y1} y2={k.leader.y2} stroke={t.axis} strokeWidth={1} />)}
          {scene.dots.map((d) => {
            const c = color(d.e.lane);
            return (
              <G key={`d-${d.e.id}`} onPress={() => onOpen(d.e.id)} aria-label={label(d.e)} {...(hover(d.e) as object)}>
                {d.band ? <Rect x={d.band.x} y={d.y - 5} width={d.band.w} height={10} rx={5} fill={c} opacity={0.18} /> : null}
                <Circle cx={d.cx} cy={d.y} r={d.r + 6} fill="transparent" />
                {d.prominent ? null : <Circle cx={d.cx} cy={d.y} r={d.fuzzy ? d.r - 1 : d.r} fill={d.fuzzy ? t.page : c} stroke={c} strokeWidth={d.fuzzy ? 2 : 0}
                  opacity={0.55} strokeDasharray={d.planned ? "2 2" : undefined} />}
              </G>
            );
          })}
          {over ? (
            <G aria-label="Overlay lanes (read-only)">
              {over.rows.map((r) => {
                const c = r.color ?? t.muted;
                const marks = over.marks.filter((m) => m.row === r.id);
                // One path for all the bars and one for all the ticks: a row can hold hundreds.
                const bars = marks.filter((m) => !m.dot).map((m) => `M${px(Math.max(m.x0, from))} ${m.y}H${px(Math.min(m.x1, to))}`).join("");
                const ticks = marks.filter((m) => m.dot && !m.name).map((m) => `M${px(centerOf(m))} ${m.y - 4}v8`).join("");
                return (
                  <G key={r.id}>
                    <SvgLine x1={from} x2={to} y1={r.y} y2={r.y} stroke={c} strokeWidth={1} opacity={0.3} />
                    {bars ? <Path d={bars} stroke={c} strokeWidth={6} opacity={0.35} fill="none" /> : null}
                    {ticks ? <Path d={ticks} stroke={c} strokeWidth={1.5} opacity={0.4} fill="none" /> : null}
                    {marks.filter((m) => m.name).map((m) => (
                      <G key={m.e.id} aria-label={`${plain(m.e.title)}, ${dates(m.e)}${m.e.label ? ` (${m.e.label})` : ""}`}>
                        <Circle cx={centerOf(m)} cy={m.y} r={8} fill="transparent" />
                      </G>
                    ))}
                  </G>
                );
              })}
            </G>
          ) : null}
        </Svg>
        </View>
        </View>
      )}
      {/* Words, round marks and cards lie over the lines and are not stretched with them: a pinch moves them apart, no more. */}
      {scene.ticks.filter((k) => up(k.x)).map((k) => <Words key={`t-${k.at}`} unscale={unscale} x={at(k.x) + 4} y={AXIS_H - 12} size={11} color={k.major ? t.ink2 : t.muted} weight={k.major ? "600" : "400"} text={k.label} />)}
      {scene.nowX !== null ? <Words unscale={unscale} x={at(scene.nowX) - 4} y={(over ? over.top : H) - 5} size={11} color={t.accent} end text="today" /> : null}
      {scene.trunk.root < from || scene.trunk.root > to ? null : dot("root", scene.trunk.root, scene.trunkY, 4.5, t.trunk)}
      {scene.branches.map((b) => (b.joint && up(b.joint.x) ? dot(`j-${b.e.id}`, b.joint.x, b.joint.y, 3.75, t.page, color(b.e.lane, b.variant), 1.5) : null))}
      {scene.dots.filter((d) => d.prominent && up(d.cx)).map((d) => dot(`p-${d.e.id}`, d.cx, d.y, d.r, d.fuzzy ? t.page : color(d.e.lane), color(d.e.lane), d.fuzzy ? 2 : 0, d.planned))}
      {scene.branches.map((b) => (b.label && up(b.label.x) ? (
        <Words key={`n-${b.e.id}`} unscale={unscale} x={at(b.label.x)} y={b.label.y} size={b.label.small ? 10 : 12} color={t.ink2} weight={b.label.weight >= 600 ? "600" : "400"} halo={t.page}
          tag={b.label.tag} tagColor={color(b.e.lane, b.variant)} text={b.label.text} e={b.e} onOpen={onOpen} onPoint={onPoint} onBare={onBare} />
      ) : null))}
      {over?.marks.map((m) => {
        if (!m.name || !up(centerOf(m))) return null;
        const key = `${m.row}-${m.e.id}`;
        return (
          <Fragment key={key}>
            {m.dot ? dot(key, centerOf(m), m.y, 4, m.e.color ?? over.rows.find((r) => r.id === m.row)?.color ?? t.muted) : null}
            <Words unscale={unscale} x={at(centerOf(m)) + m.name.x - centerOf(m)} anchor={at(centerOf(m))} y={m.y - 10} size={11} color={t.ink} weight="500" text={m.name.text} />
          </Fragment>
        );
      })}
      {/* left to right, so Tab goes through the events in time order (the scene lists them by importance) */}
      {scene.cards.filter((k) => up(k.leader.x)).sort((a, b) => a.left - b.left).map((k) => (
        <Card key={`c-${k.e.id}`} unscale={unscale} e={k.e} date={k.date} x={at(k.leader.x) + k.left - k.leader.x} anchor={at(k.leader.x)} y={k.top} w={scene.card.w} h={scene.card.h} color={color(k.e.lane)} t={t}
          focusable={k.leader.x >= 0 && k.leader.x <= W} onOpen={onOpen} />
      ))}
    </>
  );
});

/** How much of a drawing that reaches from `lo` to `hi` is put up, on a phone: what is in view at once, and the rest half a screen at
 *  a time, as putting it all up in one go holds up whatever moves. A drawing that goes on from the last one starts with what that had.
 *  `steps`: where its window lies; `on`: what it lies on. */
function useUnrolled(lo: number, hi: number, W: number, steps: number, scale: number, on: unknown): [number, number] {
  const all = Platform.OS === "web";
  const [, next] = useState(0);
  const had = useRef<{ on: unknown; scale: number; W: number; seen: [number, number] } | null>(null);
  const h = had.current;
  const goesOn = !!h && h.on === on && h.W === W && Math.abs(h.scale / scale - 1) < 1e-6 && h.seen[0] < hi && h.seen[1] > lo;
  const seen: [number, number] = all ? [lo, hi] : goesOn ? [Math.max(lo, h.seen[0]), Math.min(hi, h.seen[1])] : [Math.max(lo, steps - W / 2), Math.min(hi, steps + W * 1.5)];
  const before = seen[0] - lo, after = hi - seen[1], nearer = seen[1] - steps - W <= steps - seen[0]; // whether the right side is the shorter
  useLayoutEffect(() => { had.current = { on, scale, W, seen }; });
  useEffect(() => {
    if (before <= 0 && after <= 0) return;
    let id = requestAnimationFrame(() => {
      id = requestAnimationFrame(() => {
        const now = had.current;
        if (!now) return;
        now.seen = after > 0 && (nearer || before <= 0) ? [now.seen[0], now.seen[1] + W / 2] : [now.seen[0] - W / 2, now.seen[1]];
        next((n) => n + 1);
      });
    });
    return () => cancelAnimationFrame(id);
  });
  return seen;
}

/** One strip of a phone's lines (core/graph-tiles.ts). Painted again only when what is on it changes. */
const Strip = memo(function Strip({ tile, H, onOpen, onPress }: { tile: Tile; H: number; onOpen(id: string): void; onPress(ev: GestureResponderEvent): void }) {
  const { x, w, strokes, fade } = tile;
  const faded = fade ? [...new Set(strokes.filter((s) => s.fade).map((s) => s.stroke))] : [];
  return (
    <Pressable accessible={false} onPress={onPress} style={{ position: "absolute", left: x, top: 0, width: w, height: H }}>
      <Svg width={w + 2} height={H} style={{ position: "absolute", left: -1, top: 0 }}>
        {fade ? (
          <Defs>
            {faded.map((c, i) => (
              <LinearGradient key={c} id={`fade-${i}`} gradientUnits="userSpaceOnUse" x1={fade.x1} y1={0} x2={fade.x2} y2={0}>
                <Stop offset="0" stopColor={c} stopOpacity={1} />
                <Stop offset="1" stopColor={c} stopOpacity={0} />
              </LinearGradient>
            ))}
          </Defs>
        ) : null}
        <G transform={`translate(${1 - x} 0)`}>
        {strokes.map((s, i) => (
          <Path key={i} d={s.d} stroke={s.fade ? `url(#fade-${faded.indexOf(s.stroke)})` : s.stroke} strokeWidth={s.w} opacity={s.op ?? 1} fill={s.fill ?? "none"}
            strokeDasharray={s.dash} strokeLinecap={s.round ? "round" : "butt"} onPress={s.id ? () => onOpen(s.id!) : undefined} />
        ))}
        </G>
      </Svg>
    </Pressable>
  );
}, (a, b) => a.tile.key === b.tile.key && a.H === b.H && a.onOpen === b.onOpen);

type Unscale = Animated.AnimatedInterpolation<number>;
/** Placed at `left`, `width` wide, and kept from stretching: only its `anchor` moves with the drawing. */
const pin = (unscale: Unscale, anchor: number, left: number, width: number) => {
  const d = anchor - left - width / 2;
  return { left, width, transform: [{ translateX: d }, { scaleX: unscale }, { translateX: -d }] };
};
/** The same as before, but for a place that differs by less than anyone can see (it is worked out anew for each drawing). */
const same = <P extends object>(a: P, b: P) => {
  const p = a as Record<string, unknown>, q = b as Record<string, unknown>;
  return Object.keys({ ...p, ...q }).every((k) => p[k] === q[k] || (typeof p[k] === "number" && typeof q[k] === "number" && Math.abs(p[k] - q[k]) < 0.3)
    || (k === "e" && sameEvent(p[k] as EventSummary, q[k] as EventSummary)));
};
const sameEvent = (a?: EventSummary, b?: EventSummary) => !!a && !!b && a.id === b.id && a.title === b.title && a.summary === b.summary && a.picture === b.picture && a.start === b.start && a.end === b.end && a.ongoing === b.ongoing;

const Dot = memo(function Dot({ unscale, x, y, r, fill, ring, ringW, dashed }: { unscale: Unscale; x: number; y: number; r: number; fill: string; ring: string; ringW: number; dashed: boolean }) {
  return <Animated.View style={[pin(unscale, x, x - r, 2 * r), { position: "absolute", pointerEvents: "none", top: y - r, height: 2 * r, borderRadius: r, backgroundColor: fill, borderColor: ring, borderWidth: ringW, borderStyle: dashed ? "dashed" : "solid" }]} />;
}, same);

/** As tall as the date and two lines of summary beside it. */
const THUMB = 47;
const Card = memo(function Card({ unscale, e, date, x, anchor, y, w, h, color, t, focusable, onOpen }: {
  unscale: Unscale; e: EventSummary; date: string; x: number; anchor: number; y: number; w: number; h: number; color: string; t: Theme; focusable: boolean; onOpen(id: string): void;
}) {
  const summary = plain(e.summary ?? "");
  return (
    <Animated.View style={[{ position: "absolute", top: y, height: h }, pin(unscale, anchor, x, w)]}>
      <Pressable role="button" aria-label={label(e)} onPress={() => onOpen(e.id)} focusable={focusable}
        style={[styles.card, { borderColor: t.grid, backgroundColor: t.surface, borderTopColor: color }]}>
        <Text numberOfLines={2} style={{ color: t.ink, fontWeight: "600", fontSize: size.small, lineHeight: 17 }}>{plain(e.title)}</Text>
        <View style={{ flexDirection: "row", gap: 6 }}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text numberOfLines={1} style={{ color: t.muted, fontSize: 12, lineHeight: 15 }}>{date}</Text>
            {summary ? <Text numberOfLines={2} style={{ color: t.ink2, fontSize: 12, lineHeight: 15 }}>{summary}</Text> : null}
          </View>
          {e.picture ? <Thumb path={e.picture} side={THUMB} /> : null}
        </View>
      </Pressable>
    </Animated.View>
  );
}, same);

const WORDS_W = 240;
/** A line of text on the graph, its baseline at `y`, starting at `x` (or ending there). It moves with `anchor` (default `x`). With an
 *  event `e` it opens it. */
const Words = memo(function Words({ unscale, x, y, anchor = x, size: px, color, weight = "400", halo, end, tag, tagColor, text, e, onOpen, onPoint, onBare }: {
  unscale: Unscale; x: number; y: number; anchor?: number; size: number; color: string; weight?: "400" | "500" | "600"; halo?: string; end?: boolean;
  tag?: string; tagColor?: string; text: string; e?: EventSummary; onOpen?(id: string): void; onPoint?: DrawingProps["onPoint"]; onBare?(): void;
}) {
  const line = px + 4;
  const hover = Platform.OS === "web" && e && onPoint ? { onMouseEnter: (ev: { clientX: number; clientY: number }) => onPoint(e, ev), onMouseLeave: onBare } : {};
  return (
    <Animated.View style={[{ position: "absolute", top: y - Math.round(px * 0.93 + (line - px * 1.17) / 2), pointerEvents: e ? "box-none" : "none", alignItems: end ? "flex-end" : "flex-start" }, pin(unscale, anchor, end ? x - WORDS_W : x, WORDS_W)]}>
      <Text numberOfLines={1} onPress={e && onOpen ? () => onOpen(e.id) : undefined} accessible={false} {...(hover as object)}
        style={[{ color, fontSize: px, lineHeight: line, fontWeight: weight, includeFontPadding: false }, halo ? { textShadowColor: halo, textShadowRadius: 3, textShadowOffset: { width: 0, height: 0 } } : null]}>
        {tag ? <Text style={{ color: tagColor, fontWeight: "700" }}>{tag}</Text> : null}{text}
      </Text>
    </Animated.View>
  );
}, same);

const px = (v: number) => Math.round(v * 10) / 10;
const clampTip = (x: number, max: number) => Math.max(6, Math.min(x, max));

const styles = StyleSheet.create({
  // the overlays' ground and the names of their rows stay put while the drawing slides between them
  band: { position: "absolute", left: 0, right: 0, bottom: 0, borderTopWidth: 1, borderStyle: "dashed" },
  row: { position: "absolute", left: 0, right: 0 },
  rowLabel: { position: "absolute", left: 0, top: 4, paddingLeft: 4, paddingRight: 6, fontSize: 11, lineHeight: 17, fontWeight: "600" },
  picked: { position: "absolute", width: 12, height: 12, borderRadius: 6, borderWidth: 2 },
  tip: { position: "absolute", width: 260, borderWidth: 1, borderRadius: radius, padding: 8, gap: 2 },
  host: { flex: 1, minHeight: 360, overflow: "hidden", position: "relative" },
  card: { flex: 1, borderWidth: 1, borderTopWidth: 3, borderRadius: radius, paddingHorizontal: 8, paddingVertical: 7, gap: 2, overflow: "hidden" },
  empty: { position: "absolute", left: 0, right: 0, top: "40%", alignItems: "center", gap: 8 },
});
