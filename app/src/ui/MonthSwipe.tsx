// The phone app's calendar turns with a swipe: the month follows the finger, and past a third of the way (or a flick) the next one
// slides in from the other side. An up and down drag still scrolls the page.
import { useRef, type ReactNode } from "react";
import { Platform, Animated, PanResponder, View, useWindowDimensions } from "react-native";
import { haptic } from "./haptics";
import { useReducedMotion } from "./motion";

export function MonthSwipe({ onTurn, children }: { onTurn: (n: 1 | -1) => void; children: ReactNode }) {
  const x = useRef(new Animated.Value(0)).current;
  const now = useRef({ onTurn, w: 0, reduce: false });
  now.current = { onTurn, w: useWindowDimensions().width, reduce: useReducedMotion() };
  const pan = useRef(PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_e, g) => Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.6,
    onPanResponderMove: (_e, g) => x.setValue(g.dx),
    onPanResponderTerminationRequest: () => false,
    onPanResponderRelease: (_e, g) => {
      const { w, reduce } = now.current;
      const turn = Math.abs(g.dx) > w / 3 || (Math.abs(g.vx) > 0.4 && Math.abs(g.dx) > 24);
      const home = () => Animated.spring(x, { toValue: 0, useNativeDriver: Platform.OS !== "web", speed: 24, bounciness: 0 }).start();
      if (!turn) return home();
      const n = g.dx < 0 ? 1 : -1;
      haptic.tick();
      if (reduce) { x.setValue(0); now.current.onTurn(n); return; }
      Animated.timing(x, { toValue: -n * w, duration: 120, useNativeDriver: Platform.OS !== "web" }).start(() => { now.current.onTurn(n); x.setValue(n * w * 0.5); home(); });
    },
    onPanResponderTerminate: () => x.setValue(0),
  })).current;
  return <View {...pan.panHandlers} style={{ overflow: "hidden" }}><Animated.View style={{ transform: [{ translateX: x }] }}>{children}</Animated.View></View>;
}
