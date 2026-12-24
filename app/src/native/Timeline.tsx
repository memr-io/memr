// The timeline in the phone app: the list, the graph, the calendar and the journal under one header, with the views to switch between where a title
// would be (the tab under it already says Timeline), and search, what is shown, and adding beside it. /timeline/graph and
// /timeline/calendar and /timeline/journal open here too (TimelineAt).
import { useLocalSearchParams, useRouter } from "expo-router";
import { memo, useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import CalendarView from "../app/timeline/calendar";
import GraphView from "../app/timeline/graph";
import ListView from "../app/timeline/index";
import JournalView from "../app/timeline/journal";
import { Seg } from "../ui/bits";
import { KeptViews } from "../ui/KeptViews";
import { HeaderButton } from "../ui/PhoneScreen.native";
import { addSheet, touch } from "../ui/phone";
import { useTheme } from "../ui/theme";
import { calendarDay } from "../ui/timeline-view";

type At = "list" | "graph" | "calendar" | "journal";
const VIEWS: [At, string][] = [["list", "List"], ["graph", "Graph"], ["calendar", "Month"], ["journal", "Journal"]]; // "Month": four fit beside the buttons
const BODY = { list: memo(ListView), graph: memo(GraphView), calendar: memo(CalendarView), journal: memo(JournalView) };

export default function Timeline() {
  const t = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { view } = useLocalSearchParams<{ view?: string }>();
  const asked = VIEWS.find(([v]) => v === view)?.[0];
  const [at, setAt] = useState<At>(asked ?? "list");
  useEffect(() => { if (asked) setAt(asked); }, [asked]);
  // a view picked by hand ends what an address asked for, so that the same address can ask again
  const pick = (v: At) => { setAt(v); if (asked) setTimeout(() => router.setParams({ view: undefined, m: undefined, d: undefined } as never), 300); };
  // the ones drawn so far; the others follow, out of sight, once the first has settled
  const [drawn, setDrawn] = useState<At[]>([at]);
  useEffect(() => { const id = setTimeout(() => setDrawn(VIEWS.map(([v]) => v)), 1500); return () => clearTimeout(id); }, []);
  const bodies = useMemo(() => VIEWS.map(([v]) => { const Body = BODY[v]; return [v, v === at || drawn.includes(v) ? <Body key={v} /> : null] as [At, React.ReactNode]; }), [at, drawn]);
  return (
    <View style={{ flex: 1, backgroundColor: t.page }}>
      <View style={[styles.bar, { paddingTop: insets.top + 6 }]}>
        <View style={{ flex: 1, maxWidth: 420 }}><Seg label="Timeline view" value={at} options={VIEWS} onChange={pick} /></View>
        <View style={styles.buttons}>
          <HeaderButton action={{ label: "Search", icon: "search", onPress() {} }} onPress={() => router.push("/search")} />
          <HeaderButton action={{ label: "What is shown", icon: "options", onPress() {} }} onPress={() => router.push(`/timeline-options?at=${at}` as never)} />
          <HeaderButton action={{ label: at === "journal" ? "Add to the journal" : "Add event", icon: "add", onPress() {} }} onPress={() => router.push(at === "journal" ? addSheet("journal") as never : `/event/new${at === "calendar" && calendarDay.picked ? `?start=${calendarDay.picked}` : ""}` as never)} />
        </View>
      </View>
      <KeptViews on={at} views={bodies} />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingLeft: touch.pad, paddingRight: 10, paddingBottom: 6 },
  buttons: { flexDirection: "row" },
});
