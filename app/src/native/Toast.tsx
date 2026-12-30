// What the last action did, in a pill over the bottom of the screen that leaves by itself; an error stays until it is tapped away. A
// to-do ticked off offers Undo there.
import { usePathname } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Animated, Platform, Pressable, StyleSheet, Text } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { TABS } from "../core/routes";
import { haptic } from "../ui/haptics";
import { useReducedMotion } from "../ui/motion";
import { useStatus } from "../ui/status";
import { useTheme } from "../ui/theme";

const TAB_BAR = 49;

export function Toast() {
  const t = useTheme();
  const { status, clear } = useStatus();
  const insets = useSafeAreaInsets();
  const path = usePathname();
  const reduce = useReducedMotion();
  const overTabs = TABS.some((x) => path === `/${x.route}`) || path.startsWith("/timeline");
  const [shown, setShown] = useState(status); // kept while it leaves
  const at = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (status) { setShown(status); if (status.error) haptic.bad(); }
    const a = Animated.timing(at, { toValue: status ? 1 : 0, duration: status ? 180 : 140, useNativeDriver: Platform.OS !== "web" });
    a.start(({ finished }) => { if (finished && !status) setShown(null); });
    return () => a.stop();
  }, [status, at]);
  if (!shown) return null;
  return (
    <Animated.View pointerEvents="box-none" style={[styles.at, { bottom: insets.bottom + 12 + (overTabs ? TAB_BAR : 0), opacity: at, transform: reduce ? [] : [{ translateY: at.interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) }] }]}>
      <Pressable onPress={clear} accessibilityLiveRegion="polite" style={[styles.pill, { backgroundColor: shown.error ? t.danger : t.ink }]}>
        <Text role="status" style={{ color: t.page, fontSize: 15, flexShrink: 1 }}>{shown.text}</Text>
        {shown.undo ? (
          <Pressable role="button" hitSlop={14} onPress={() => { haptic.tick(); clear(); shown.undo?.(); }}>
            {({ pressed }) => <Text style={{ color: t.page, fontSize: 15, fontWeight: "700", textDecorationLine: "underline", opacity: pressed ? 0.6 : 1 }}>Undo</Text>}
          </Pressable>
        ) : null}
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  at: { position: "absolute", left: 16, right: 16, alignItems: "center" },
  pill: { flexDirection: "row", alignItems: "center", gap: 16, borderRadius: 22, paddingHorizontal: 18, paddingVertical: 11, maxWidth: 480 },
});
