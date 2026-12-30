// What the phone app raises as a sheet, in a browser: it comes up over the page it was opened from (under.tsx), and goes with a drag down, a
// press beside it, Escape, its Close or the browser's Back. It has an address of its own. It is made afresh each time it opens, as a screen
// left behind here is otherwise kept, with what was typed in it.
import { useIsFocused } from "expo-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Modal, PanResponder, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useDocTitle } from "./doc-title";
import { useLeave } from "./nav-trail";
import { HeaderButton } from "./PhoneScreen";
import { useTheme } from "./theme";

type Props = { title: string; /** At most half the window, and the page behind stays lit: what is changed here shows there. */ half?: boolean; children: ReactNode };

export function SheetPage(p: Props) {
  useDocTitle(p.title);
  return useIsFocused() ? <Raised {...p} /> : null;
}

const still = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** How much of the window's foot the on-screen keyboard covers: the browser moves nothing fixed out of its way. */
function useKeyboard(): number {
  const [h, setH] = useState(0);
  useEffect(() => {
    const v = typeof window === "undefined" ? null : window.visualViewport;
    if (!v) return;
    const see = () => setH(v.scale > 1.01 ? 0 : Math.max(0, Math.round(window.innerHeight - v.height - v.offsetTop)));
    see();
    v.addEventListener("resize", see); v.addEventListener("scroll", see);
    return () => { v.removeEventListener("resize", see); v.removeEventListener("scroll", see); };
  }, []);
  return h;
}

function Raised({ title, half, children }: Props) {
  const t = useTheme();
  const leave = useLeave();
  const { height } = useWindowDimensions();
  const keyboard = useKeyboard();
  const down = useRef(new Animated.Value(still() ? 0 : height)).current; // how far down it is: 0 is open
  const going = useRef(false);
  const move = (to: number, then?: () => void) => Animated.timing(down, { toValue: to, duration: still() ? 0 : to ? 180 : 260, easing: to ? Easing.in(Easing.quad) : Easing.out(Easing.cubic), useNativeDriver: false }).start(then);
  const close = () => { if (going.current) return; going.current = true; move(height, leave); };
  useEffect(() => { move(0); }, []);
  const now = useRef({ close, move }); now.current = { close, move };
  const drag = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true, // (Close, on it, takes its own presses)
    onMoveShouldSetPanResponder: (_, g) => g.dy > 4 && g.dy > Math.abs(g.dx),
    onPanResponderMove: (_, g) => down.setValue(Math.max(0, g.dy)),
    onPanResponderRelease: (_, g) => (g.dy > 90 || g.vy > 0.6 ? now.current.close() : now.current.move(0)),
    onPanResponderTerminate: () => now.current.move(0),
  })).current;
  const shade = down.interpolate({ inputRange: [0, height], outputRange: [1, 0], extrapolate: "clamp" });
  return (
    <Modal visible transparent animationType="none" onRequestClose={close}>
      <View style={[styles.fill, { paddingBottom: keyboard }]}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: half ? "transparent" : t.scrim, opacity: shade }]} />
        <Pressable aria-label={`Close ${title}`} tabIndex={-1} style={StyleSheet.absoluteFill} onPress={close} />
        <Animated.View testID="sheet" style={[styles.sheet, { backgroundColor: t.raised, borderColor: t.grid, maxHeight: half && !keyboard ? "55%" : "94%", transform: [{ translateY: down }] }]}>
          <View {...drag.panHandlers} style={styles.top}>
            <View style={[styles.grip, { backgroundColor: t.muted }]} />
            <HeaderButton action={{ label: "Close", onPress() {} }} onPress={close} />
          </View>
          <ScrollView style={styles.body} keyboardShouldPersistTaps="handled">{children}</ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, justifyContent: "flex-end" },
  sheet: { width: "100%", maxWidth: 560, alignSelf: "center", borderTopLeftRadius: 20, borderTopRightRadius: 20, borderWidth: StyleSheet.hairlineWidth, borderBottomWidth: 0, overflow: "hidden" },
  top: { alignItems: "flex-end", paddingHorizontal: 10, paddingTop: 4, zIndex: 1, touchAction: "none", userSelect: "none", cursor: "grab" } as object,
  grip: { position: "absolute", top: 7, left: "50%", marginLeft: -18, width: 36, height: 5, borderRadius: 3, opacity: 0.45 },
  body: { flexGrow: 0, flexShrink: 1, marginTop: -24 },
});
