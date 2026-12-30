// The timeline's bar in a narrow browser window: its four views where a title would be, then search, what is shown, and adding, as the phone
// app has them (native/Timeline.tsx). Each view keeps its own address here.
import { usePathname, useRouter } from "expo-router";
import { useRef } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Seg } from "./bits";
import { useDocTitle } from "./doc-title";
import { HeaderButton } from "./PhoneScreen";
import { addSheet, touch } from "./phone";
import { calendarDay } from "./timeline-view";

type At = "list" | "graph" | "calendar" | "journal";
const VIEWS: [At, string][] = [["list", "List"], ["graph", "Graph"], ["calendar", "Month"], ["journal", "Journal"]];

export function TimelineBar() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const path = usePathname();
  useDocTitle("Timeline");
  // out of sight behind another view, it stays on the one it showed
  const was = useRef<At>("list");
  if (path === "/timeline" || path.startsWith("/timeline/")) was.current = VIEWS.find(([v]) => path === `/timeline/${v}`)?.[0] ?? "list";
  const at = was.current;
  const add = () => router.push((at === "journal" ? addSheet("journal") : `/event/new${at === "calendar" && calendarDay.picked ? `?start=${calendarDay.picked}` : ""}`) as never);
  return (
    <View testID="phone-bar" style={[styles.bar, { paddingTop: insets.top + 6 }]}>
      <View style={{ flex: 1, maxWidth: 420 }}><Seg label="Timeline view" value={at} options={VIEWS} onChange={(v) => router.replace((v === "list" ? "/timeline" : `/timeline/${v}`) as never)} /></View>
      <View style={{ flexDirection: "row" }}>
        <HeaderButton action={{ label: "Search", icon: "search", onPress() {} }} onPress={() => router.push("/search")} />
        <HeaderButton action={{ label: "What is shown", icon: "options", onPress() {} }} onPress={() => router.push(`/timeline-options?at=${at}` as never)} />
        <HeaderButton action={{ label: at === "journal" ? "Add to the journal" : "Add event", icon: "add", onPress() {} }} onPress={add} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingLeft: touch.pad, paddingRight: 10, paddingBottom: 6 },
});
