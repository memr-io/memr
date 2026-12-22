// The timeline graph, drawn with react-native-svg from core/graph-scene.ts. Drag to pan; pinch (two fingers) or the mouse wheel
// to zoom; on the web, arrow keys pan and + and - zoom while it has focus. A dot, branch or card opens its event.
import { useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { ActivityIndicator, PanResponder, Platform, Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from "react-native";
import Svg, { Circle, Defs, G, Line as SvgLine, LinearGradient, Path, Rect, Stop, Text as SvgText, TSpan } from "react-native-svg";
import { laneLook } from "../core/lanes";
import { AXIS_H, VARIANTS, buildScene, estimate, type Measure } from "../core/graph-scene";
import { MAX_OVERLAY_ROWS, OVERLAY_PAD, OVERLAY_ROW, overlayScene } from "../core/overlay-scene";
import { describeDates, plain, type EventSummary, type LaneDef, type OverlayEvent, type OverlayLane } from "../core/shared";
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

const FONT = "system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
const MINOR = new Set(["home", "band", "travel"]);

export interface GraphProps {
  events: EventSummary[];
  lanes: LaneDef[];
  birth: number;
  w0: number;
  w1: number;
  loading: boolean;
  /** Pan or zoom: the window moved to [a, b] (the screen clamps it). */
  onWindow(a: number, b: number): void;
  onSelect(id: string): void;
  /** Lanes laid over the graph from elsewhere (ext().overlays): drawn read-only in their own rows under it. */
  overlays?: { lanes: OverlayLane[]; events: OverlayEvent[] };
}

export function LifeGraph({ events, lanes, birth, w0, w1, loading, onWindow, onSelect, overlays }: GraphProps) {
  const t = useTheme();
  const reduce = useReducedMotion();
  const measure = useMeasure();
  const [box, setBox] = useState({ W: 0, H: 0 });
  const now = Date.now();
  const laneOrder = useMemo(() => lanes.filter((l) => !l.hidden).map((l) => l.key), [lanes]);
  // The overlay rows take the bottom of the box; the person's own graph keeps the rest.
  const overlayRows = Math.min(MAX_OVERLAY_ROWS, (overlays?.lanes ?? []).filter((l) => l.added && l.shown).length);
  const band = overlayRows ? OVERLAY_PAD + overlayRows * OVERLAY_ROW : 0;
  const H = Math.max(0, box.H - band);
  const scene = useMemo(() => (box.W && H ? buildScene({ events, birth, w0, w1, W: box.W, H, now, laneOrder, measure }) : null),
    // `now` moves every render; the scene only needs a fresh one when its inputs change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [events, birth, w0, w1, box.W, H, laneOrder, measure]);
  const over = useMemo(() => (overlays && band && box.W ? overlayScene({ lanes: overlays.lanes, events: overlays.events, w0, w1, W: box.W, top: H, now }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [overlays, band, box.W, H, w0, w1]);
  const color = (lane: string, v = 0) => variantColor(laneLook(lanes, lane, t).color, v, t);

  const host = useRef<ComponentRef<typeof View>>(null);
  // Pan and zoom work on the latest window, held in a ref so the gesture handlers (made once) see it.
  const win = useRef({ w0, w1, W: box.W, onWindow });
  win.current = { w0, w1, W: box.W, onWindow };
  const zoomAt = (px: number, factor: number) => {
    const { w0: a, w1: b, W } = win.current;
    const at = a + (px / (W || 1)) * (b - a);
    win.current.onWindow(at - (at - a) * factor, at + (b - at) * factor);
  };
  const panBy = (px: number) => {
    const { w0: a, w1: b, W } = win.current;
    const d = (px / (W || 1)) * (b - a);
    win.current.onWindow(a + d, b + d);
  };
  // `left`: the graph's left edge on the page, so the point between two fingers is found whatever child they touch
  // (a touch's locationX is relative to the dot or card under it, not the graph).
  const gesture = useRef({ x: 0, pinch: 0, left: 0 });
  const findLeft = () => host.current?.measure((_x, _y, _w, _h, pageX) => { if (Number.isFinite(pageX)) gesture.current.left = pageX; });
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    // Capture: a drag that starts on a dot or card still pans (a tap still opens it).
    onMoveShouldSetPanResponderCapture: (_e, g) => Math.abs(g.dx) + Math.abs(g.dy) > 4 || g.numberActiveTouches === 2,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => { gesture.current.x = 0; gesture.current.pinch = 0; findLeft(); },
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
      } else gesture.current.pinch = 0;
    },
    onPanResponderRelease: () => { gesture.current.pinch = 0; },
  }), []); // eslint-disable-line react-hooks/exhaustive-deps

  // The web's wheel (and trackpad pinch, which arrives as a wheel with ctrl) and keys.
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const el = host.current as unknown as HTMLElement | null;
    if (!el) return;
    const wheel = (ev: WheelEvent) => {
      ev.preventDefault();
      const unit = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? el.clientWidth : 1;
      const dx = ev.deltaX * unit, dy = ev.deltaY * unit;
      const px = ev.clientX - el.getBoundingClientRect().left;
      if (Math.abs(dx) > Math.abs(dy) && !ev.ctrlKey) panBy(dx);
      else zoomAt(px, Math.exp(dy * (ev.ctrlKey ? 0.01 : 0.0015)));
    };
    const key = (ev: KeyboardEvent) => {
      const W = el.clientWidth;
      if (ev.key === "ArrowLeft") panBy(-W * 0.15);
      else if (ev.key === "ArrowRight") panBy(W * 0.15);
      else if (ev.key === "+" || ev.key === "=") zoomAt(W / 2, 1 / 1.5);
      else if (ev.key === "-" || ev.key === "_") zoomAt(W / 2, 1.5);
      else return;
      ev.preventDefault();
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
    el.addEventListener("wheel", wheel, { passive: false });
    el.addEventListener("keydown", key);
    return () => {
      el.removeEventListener("wheel", wheel); el.removeEventListener("keydown", key);
      for (const [type, fn] of doc) document.removeEventListener(type, fn);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setBox({ W: Math.round(width), H: Math.round(height) });
    findLeft();
  };
  const label = (e: EventSummary) => `${plain(e.title)}, ${describeDates(e)}`;
  // On the web, pointing at a dot or branch shows what it is (a card already says it all).
  type Tipped = Pick<EventSummary, "title" | "summary" | "start" | "start_precision" | "end" | "end_precision" | "ongoing">;
  const [tip, setTip] = useState<{ e: Tipped; x: number; y: number; note?: string } | null>(null);
  const hover = (e: Tipped, note?: string) => (Platform.OS !== "web" ? {} : {
    onMouseEnter: (ev: { clientX: number; clientY: number }) => {
      const r = (host.current as unknown as HTMLElement | null)?.getBoundingClientRect();
      if (r) setTip({ e, x: ev.clientX - r.left, y: ev.clientY - r.top, note });
    },
    onMouseLeave: () => setTip(null),
  });
  const dates = (e: Tipped) => describeDates(e as EventSummary);
  const lanesShown = useMemo(() => [...new Set(events.map((e) => e.lane))], [events]);

  return (
    <View ref={host} onLayout={onLayout} {...responder.panHandlers} focusable aria-label="Timeline graph. Drag to pan; pinch, the wheel, or plus and minus to zoom; arrow keys pan."
      style={[styles.host, { backgroundColor: t.page }]}>
      {scene ? (
        <Svg width={box.W} height={box.H} style={StyleSheet.absoluteFill}>
          <Defs>
            {[["trunk", t.trunk] as [string, string], ...lanesShown.flatMap((l) => Array.from({ length: VARIANTS }, (_, v): [string, string] => [`${l}-${v}`, color(l, v)]))].map(([id, c]) => (
              <LinearGradient key={id} id={`fade-${id}`} gradientUnits="userSpaceOnUse" x1={scene.fadeFrom} y1={0} x2={scene.nowX ?? box.W} y2={0}>
                <Stop offset="0" stopColor={c} stopOpacity={1} />
                <Stop offset="1" stopColor={c} stopOpacity={0} />
              </LinearGradient>
            ))}
          </Defs>
          <G>
            {scene.ticks.map((k) => (
              <G key={`${k.x}-${k.label}`}>
                {k.major ? <SvgLine x1={k.x} x2={k.x} y1={AXIS_H - 6} y2={box.H} stroke={t.grid} strokeWidth={1} /> : null}
                <SvgText fontFamily={FONT} x={k.x + 4} y={AXIS_H - 12} fill={k.major ? t.ink2 : t.muted} fontSize={11} fontWeight={k.major ? "600" : "400"}>{k.label}</SvgText>
              </G>
            ))}
          </G>
          {scene.nowX !== null ? (
            <G>
              <SvgLine x1={scene.nowX} x2={scene.nowX} y1={AXIS_H} y2={box.H} stroke={t.accent} strokeWidth={1} strokeDasharray="3 3" />
              <SvgText fontFamily={FONT} x={scene.nowX - 4} y={AXIS_H + 12} fill={t.accent} fontSize={11} textAnchor="end">today</SvgText>
            </G>
          ) : null}
          <Path d={`M${scene.trunk.x0} ${scene.trunkY}H${scene.trunk.x1}`} stroke="url(#fade-trunk)" strokeWidth={3} strokeLinecap="round" fill="none" />
          <Circle cx={scene.trunk.root} cy={scene.trunkY} r={4.5} fill={t.trunk} />
          {scene.branches.map((b) => {
            const c = color(b.e.lane, b.variant);
            const minor = MINOR.has(b.e.lane);
            const w = minor ? 1.5 : b.e.importance >= 8 ? 3 : 2.25;
            const op = minor ? 0.6 : 1;
            const dash = b.planned ? "5 4" : undefined;
            return (
              <G key={b.e.id} onPress={() => onSelect(b.e.id)} aria-label={label(b.e)} {...(hover(b.e) as object)}>
                {b.curves.map((d, i) => <Path key={i} d={d} stroke={c} strokeWidth={w} opacity={op} fill="none" strokeDasharray={dash} />)}
                <Path d={b.body} stroke={b.ongoing ? `url(#fade-${b.e.lane}-${b.variant})` : c} strokeWidth={w} opacity={op} fill="none" strokeLinecap="round" strokeDasharray={dash} />
                {b.gaps ? <Path d={b.gaps} stroke={c} strokeWidth={w} opacity={op * 0.8} fill="none" strokeDasharray="1 4" strokeLinecap="round" /> : null}
                <Path d={b.hit} stroke="transparent" strokeWidth={14} fill="none" />
                {b.joint ? <Circle cx={b.joint.x} cy={b.joint.y} r={3} fill={t.page} stroke={c} strokeWidth={1.5} /> : null}
                {b.label ? (
                  <G>
                    {/* A halo in the page color first, so a label stays readable where it crosses a line. */}
                    <SvgText fontFamily={FONT} x={b.label.x} y={b.label.y} fontSize={b.label.small ? 10 : 12} fontWeight={String(b.label.weight) as never} fill={t.page}
                      stroke={t.page} strokeWidth={3} strokeLinejoin="round">{b.label.tag}{b.label.text}</SvgText>
                    <SvgText fontFamily={FONT} x={b.label.x} y={b.label.y} fontSize={b.label.small ? 10 : 12} fontWeight={String(b.label.weight) as never} fill={t.ink2}>
                      {b.label.tag ? <TSpan fill={c} fontWeight="700">{b.label.tag}</TSpan> : null}{b.label.text}
                    </SvgText>
                  </G>
                ) : null}
              </G>
            );
          })}
          {scene.cards.map((k) => <SvgLine key={`l-${k.e.id}`} x1={k.leader.x} x2={k.leader.x} y1={k.leader.y1} y2={k.leader.y2} stroke={t.axis} strokeWidth={1} />)}
          {scene.dots.map((d) => {
            const c = color(d.e.lane);
            return (
              <G key={`d-${d.e.id}`} onPress={() => onSelect(d.e.id)} aria-label={label(d.e)} {...(hover(d.e) as object)}>
                {d.band ? <Rect x={d.band.x} y={d.y - 5} width={d.band.w} height={10} rx={5} fill={c} opacity={0.18} /> : null}
                <Circle cx={d.cx} cy={d.y} r={d.r + 6} fill="transparent" />
                <Circle cx={d.cx} cy={d.y} r={d.fuzzy ? d.r - 1 : d.r} fill={d.fuzzy ? t.page : c} stroke={c} strokeWidth={d.fuzzy ? 2 : 0}
                  opacity={d.prominent ? 1 : 0.55} strokeDasharray={d.planned ? "2 2" : undefined} />
              </G>
            );
          })}
          {over ? (
            <G aria-label="Overlay lanes (read-only)">
              <Rect x={0} y={over.top} width={box.W} height={over.height} fill={t.surface} opacity={0.7} />
              <SvgLine x1={0} x2={box.W} y1={over.top + 1} y2={over.top + 1} stroke={t.grid} strokeWidth={1} strokeDasharray="4 3" />
              {over.rows.map((r) => (
                <SvgLine key={`row-${r.id}`} x1={0} x2={box.W} y1={r.y} y2={r.y} stroke={r.color ?? t.muted} strokeWidth={1} opacity={0.25} />
              ))}
              {over.marks.map((m) => {
                const c = m.e.color ?? over.rows.find((r) => r.id === m.row)?.color ?? t.muted;
                const name = `${plain(m.e.title)}, ${dates(m.e)}${m.e.label ? ` (${m.e.label})` : ""}`;
                const show = () => setTip({ e: m.e, x: Math.max(m.x0, 0), y: m.y, note: m.e.label ?? undefined });
                return (
                  <G key={`o-${m.row}-${m.e.id}`} aria-label={name} onPress={show} {...(hover(m.e, m.e.label ?? undefined) as object)}>
                    {m.dot ? (
                      <>
                        <Circle cx={(m.x0 + m.x1) / 2} cy={m.y} r={8} fill="transparent" />
                        <Circle cx={(m.x0 + m.x1) / 2} cy={m.y} r={3.5} fill={t.page} stroke={c} strokeWidth={2} />
                      </>
                    ) : (
                      <Rect x={m.x0} y={m.y - 3} width={Math.max(m.x1 - m.x0, 2)} height={6} rx={3} fill={c} opacity={0.4} stroke={c} strokeWidth={1} />
                    )}
                  </G>
                );
              })}
              {over.rows.map((r) => (
                <SvgText key={`text-${r.id}`} fontFamily={FONT} x={6} y={r.y - 5} fontSize={10} fill={t.muted}>{r.label}</SvgText>
              ))}
            </G>
          ) : null}
        </Svg>
      ) : null}
      {/* left to right, so Tab goes through the events in time order (the scene lists them by importance) */}
      {scene ? [...scene.cards].sort((a, b) => a.left - b.left).map((k) => {
        const summary = plain(k.e.summary ?? "");
        return (
          <Pressable key={`c-${k.e.id}`} role="button" aria-label={label(k.e)} onPress={() => onSelect(k.e.id)}
            style={[styles.card, { left: k.left, top: k.top, width: scene.card.w, height: scene.card.h, borderColor: t.grid, backgroundColor: t.surface, borderTopColor: color(k.e.lane) }]}>
            <Text numberOfLines={2} style={{ color: t.ink, fontWeight: "600", fontSize: size.small, lineHeight: 17 }}>{plain(k.e.title)}</Text>
            <Text numberOfLines={1} style={{ color: t.muted, fontSize: 12, lineHeight: 15 }}>{k.date}</Text>
            {summary ? <Text numberOfLines={2} style={{ color: t.ink2, fontSize: 12, lineHeight: 15 }}>{summary}</Text> : null}
          </Pressable>
        );
      }) : null}
      {tip ? (
        <View role="tooltip" pointerEvents="none" style={[styles.tip, { left: clampTip(tip.x - 130, box.W - 266), top: tip.y > 120 ? tip.y - 96 : tip.y + 16, backgroundColor: t.raised, borderColor: t.grid }]}>
          <Text style={{ color: t.ink, fontWeight: "600", fontSize: size.small }}>{plain(tip.e.title)}</Text>
          <Text style={{ color: t.muted, fontSize: 12 }}>{dates(tip.e)}{tip.note ? ` · ${tip.note}` : ""}</Text>
          {tip.e.summary ? <Text numberOfLines={3} style={{ color: t.ink2, fontSize: 12 }}>{plain(tip.e.summary)}</Text> : null}
        </View>
      ) : null}
      {scene && !events.length ? (
        <View role="status" style={styles.empty} pointerEvents="none">
          {loading ? (
            <>{reduce ? null : <ActivityIndicator size="large" color={t.accent} />}<Text style={{ color: t.ink, fontWeight: "600" }}>Loading the timeline…</Text></>
          ) : (
            <><Text style={{ color: t.ink, fontWeight: "600" }}>Nothing in view</Text><Text style={{ color: t.muted }}>Zoom out, pan, or show everything.</Text></>
          )}
        </View>
      ) : null}
    </View>
  );
}

const clampTip = (x: number, max: number) => Math.max(6, Math.min(x, max));

const styles = StyleSheet.create({
  tip: { position: "absolute", width: 260, borderWidth: 1, borderRadius: radius, padding: 8, gap: 2 },
  host: { flex: 1, minHeight: 360, overflow: "hidden", position: "relative" },
  card: { position: "absolute", borderWidth: 1, borderTopWidth: 3, borderRadius: radius, paddingHorizontal: 8, paddingVertical: 7, gap: 2, overflow: "hidden" },
  empty: { position: "absolute", left: 0, right: 0, top: "40%", alignItems: "center", gap: 8 },
});
