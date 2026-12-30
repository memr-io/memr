// A strip of years down the right edge of the timeline's list: drag along it to run through the years, or tap one to go to it. The year under
// the finger is shown large beside it. To a screen reader it is one control, stepped a year at a time.
import { useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { PanResponder, StyleSheet, Text, View } from "react-native";
import { stopAt, written } from "../core/year-rail";
import { haptic } from "../ui/haptics";
import { useTheme } from "../ui/theme";

export interface Stop { title: string; /** What the strip has room for. */ short: string }
export interface RailRef { /** The list has come to this stop. */ at(stop: number): void }
export const RAIL = 40;

export function YearRail({ stops, onPick, ref }: { stops: Stop[]; onPick(stop: number): void; ref?: Ref<RailRef> }) {
  const t = useTheme();
  const [room, setRoom] = useState(0);
  const [on, setOn] = useState(0);
  const [held, setHeld] = useState(false);
  const height = Math.min(room, stops.length * 26);
  const labels = useMemo(() => written(stops.length, height, 17), [stops.length, height]);
  const now = useRef({ stops, height, onPick, on: 0, held: false, y0: 0 });
  Object.assign(now.current, { stops, height, onPick });
  const show = (i: number) => { now.current.on = i; setOn(i); };
  useImperativeHandle(ref, () => ({ at: (i) => { if (!now.current.held && i !== now.current.on) show(i); } }), []); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (i: number) => { show(i); haptic.tick(); now.current.onPick(i); };
  const finger = useMemo(() => {
    const move = (y: number, first = false) => {
      const i = stopAt(y, now.current.stops.length, now.current.height);
      if (first || i !== now.current.on) pick(i);
    };
    const let_go = () => { now.current.held = false; setHeld(false); };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => { now.current.held = true; setHeld(true); now.current.y0 = e.nativeEvent.locationY; move(now.current.y0, true); },
      onPanResponderMove: (_e, g) => move(now.current.y0 + g.dy),
      onPanResponderRelease: let_go,
      onPanResponderTerminate: let_go,
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const each = height / stops.length, at = Math.min(on, stops.length - 1);
  return (
    <View pointerEvents="box-none" style={styles.edge} onLayout={(e) => setRoom(e.nativeEvent.layout.height - 16)}>
      {held && stops[at] ? (
        <View pointerEvents="none" style={[styles.bubble, { backgroundColor: t.accent, top: (room + 16 - height) / 2 + (at + 0.5) * each - 24 }]}>
          <Text numberOfLines={1} style={{ color: t.page, fontSize: 24, fontWeight: "700" }}>{stops[at].title}</Text>
        </View>
      ) : null}
      {room > 0 ? (
        <View {...finger.panHandlers} accessible accessibilityRole="adjustable" accessibilityLabel="Year" accessibilityValue={{ text: stops[at]?.title }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={(e) => pick(Math.max(0, Math.min(stops.length - 1, now.current.on + (e.nativeEvent.actionName === "increment" ? 1 : -1))))}
          style={{ width: RAIL, height }}>
          {stops.map((s, i) => (
            <View key={i} pointerEvents="none" style={[styles.stop, { top: i * each, height: each }]}>
              {labels.has(i) || i === at
                ? <Text allowFontScaling={false} style={[styles.label, { color: i === at ? t.page : t.muted, backgroundColor: i === at ? t.accent : t.page, zIndex: i === at ? 1 : 0 }]}>{s.short}</Text>
                : null}
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  edge: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, justifyContent: "center", alignItems: "flex-end" },
  stop: { position: "absolute", left: 0, right: 0, alignItems: "center", justifyContent: "center" },
  label: { fontSize: 11, lineHeight: 15, fontWeight: "600", fontVariant: ["tabular-nums"], paddingHorizontal: 4, borderRadius: 7, overflow: "hidden" },
  bubble: { position: "absolute", right: RAIL + 12, height: 48, paddingHorizontal: 16, borderRadius: 24, justifyContent: "center" },
});
