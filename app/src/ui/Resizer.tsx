// A side panel's width the reader can change: drag the edge, or focus it and use the arrow keys (Home resets); a double
// click resets it too. The width is remembered (in the browser's storage on the web, for the session in the phone app).
import { useMemo, useRef, useState } from "react";
import { PanResponder, Platform, StyleSheet, View } from "react-native";
import { useTheme } from "./theme";

const memory = new Map<string, number>();

function load(key: string): number | null {
  if (memory.has(key)) return memory.get(key)!;
  if (Platform.OS !== "web") return null;
  try { const n = Number(globalThis.localStorage?.getItem(key)); return Number.isFinite(n) && n > 0 ? n : null; } catch { return null; }
}

function save(key: string, n: number) {
  memory.set(key, n);
  if (Platform.OS === "web") try { globalThis.localStorage?.setItem(key, String(Math.round(n))); } catch { /* private mode: this session only */ }
}

/** A width between `min` and `max`, starting at the remembered one (or `start`), and a setter that remembers it. */
export function useWidth(key: string, start: number, min: number, max: number) {
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  const [width, setWidth] = useState(() => clamp(load(key) ?? start));
  const set = (n: number) => { const c = clamp(n); setWidth(c); save(key, c); };
  return { width: clamp(width), set, reset: () => set(start), min, max };
}

/** The edge to drag, at the right of a panel `w` wide. */
export function Resizer({ w, label }: { w: ReturnType<typeof useWidth>; label: string }) {
  const t = useTheme();
  const [hot, setHot] = useState(false);
  const from = useRef(w.width);
  const live = useRef(w);
  live.current = w;
  const lastTap = useRef(0);
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => {
      const now = Date.now();
      if (now - lastTap.current < 350) live.current.reset();
      lastTap.current = now;
      from.current = live.current.width;
      setHot(true);
    },
    onPanResponderMove: (_e, g) => live.current.set(from.current + g.dx),
    onPanResponderRelease: () => setHot(false),
    onPanResponderTerminate: () => setHot(false),
  }), []);
  const key = (e: { nativeEvent: { key: string }; preventDefault?: () => void }) => {
    const step = { ArrowLeft: -16, ArrowRight: 16 }[e.nativeEvent.key];
    if (step) w.set(w.width + step);
    else if (e.nativeEvent.key === "Home") w.reset();
    else return;
    e.preventDefault?.();
  };
  return (
    <View {...responder.panHandlers}
      role="separator" aria-orientation="vertical" aria-label={label}
      aria-valuenow={Math.round(w.width)} aria-valuemin={w.min} aria-valuemax={w.max}
      focusable tabIndex={0} onKeyDown={key as never}
      onPointerEnter={() => setHot(true)} onPointerLeave={() => setHot(false)}
      style={[styles.edge, Platform.OS === "web" && ({ cursor: "col-resize" } as object)]}>
      <View style={[styles.line, { backgroundColor: hot ? t.accent : t.grid, width: hot ? 3 : StyleSheet.hairlineWidth }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  // wider than it looks, so it is easy to catch
  edge: { width: 9, marginHorizontal: -4, zIndex: 2, alignItems: "center", alignSelf: "stretch" },
  line: { flex: 1 },
});
