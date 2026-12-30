// The timeline's sheet: which lanes show, how much detail, the list's order, and zoom for a hand that cannot pinch. It covers half the
// screen and leaves the rest lit, so each change is seen as it is made.
import { useLocalSearchParams } from "expo-router";
import { Platform, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { allLanesOff } from "../core/lane-filter";
import { laneLook, useLanes } from "../core/lanes";
import { ext } from "../core/shared";
import { Btn, Seg } from "../ui/bits";
import { haptic } from "../ui/haptics";
import { setLanesOff, switchLane, useLanesOff, usePickerLanes } from "../ui/LanePicker";
import { NamespaceButton } from "../ui/Namespaces";
import { useLeave } from "../ui/nav-trail";
import { size, useTheme } from "../ui/theme";
import { graph, setTimelineView, useTimelineView } from "../ui/timeline-view";
import { PickRow } from "./PickRow";

export default function TimelineOptions() {
  const { at } = useLocalSearchParams<{ at?: string }>();
  const t = useTheme();
  const leave = useLeave();
  const insets = useSafeAreaInsets();
  const lanes = useLanes();
  const off = useLanesOff();
  const shown = usePickerLanes(lanes);
  const { all, oldestFirst } = useTimelineView();
  const head = (text: string) => <Text role="heading" style={{ color: t.ink2, fontSize: size.small, fontWeight: "600" }}>{text}</Text>;
  const every = (text: string, next: Set<string>) => <Text role="button" onPress={() => { haptic.tick(); setLanesOff(next); }} style={{ color: t.accent, fontSize: 15, paddingVertical: 6 }}>{text}</Text>;
  return (
    <ScrollView nestedScrollEnabled contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 26, paddingBottom: 24 + (Platform.OS === "android" ? insets.bottom : 0), gap: 14 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text role="heading" style={{ color: t.ink, fontSize: 20, fontWeight: "700" }}>Timeline</Text>
        {ext().namespaces ? <NamespaceButton /> : null}
      </View>
      {at === "graph" ? (
        <View style={{ flexDirection: "row", gap: 8 }}>
          <View style={{ flex: 1 }}><Btn text="Zoom out" onPress={() => graph.now?.zoom(1.5)} /></View>
          <View style={{ flex: 1 }}><Btn text="Zoom in" onPress={() => graph.now?.zoom(2 / 3)} /></View>
          <View style={{ flex: 1 }}><Btn text="Fit" label="Fit the whole life" onPress={() => graph.now?.fit()} /></View>
        </View>
      ) : null}
      {at !== "calendar" && at !== "journal" ? (
        <View style={{ gap: 6 }}>
          {head("Detail")}
          <Seg label="Detail" value={all ? "all" : "main"} options={[["main", at === "graph" ? "By zoom" : "Main events"], ["all", "Everything"]]} onChange={(v) => setTimelineView({ all: v === "all" })} />
        </View>
      ) : null}
      {at === "list" ? (
        <View style={{ gap: 6 }}>
          {head("Order")}
          <Seg label="Order" value={oldestFirst ? "old" : "new"} options={[["new", "Newest first"], ["old", "Oldest first"]]} onChange={(v) => setTimelineView({ oldestFirst: v === "old" })} />
        </View>
      ) : null}
      <View>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 32 }}>
          {head("Lanes shown")}
          <View style={{ flexDirection: "row", gap: 20 }}>
            {shown.some((l) => !off.has(l.key)) ? every("Hide all", allLanesOff(off, shown)) : null}
            {shown.some((l) => off.has(l.key)) ? every("Show all", new Set()) : null}
          </View>
        </View>
        {shown.map((l) => { const look = laneLook(lanes, l.key, t); return <PickRow key={l.key} many text={look.label} color={look.color} on={!off.has(l.key)} onPress={() => { haptic.tick(); switchLane(l.key); }} />; })}
      </View>
      <Btn text="Done" tone="primary" onPress={() => leave()} />
    </ScrollView>
  );
}
