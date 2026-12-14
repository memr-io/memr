// The timeline as a list: events by year (newest first, or oldest), with what is coming up on top. Auto detail leaves out the
// small things (importance under 3, like single flights); ?all=1 shows everything.
import { useQuery } from "@tanstack/react-query";
import { Link, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Text, View } from "react-native";
import { addDays, byYear } from "../../core/feed";
import { laneLook, useLanes } from "../../core/lanes";
import { entryPath } from "../../core/markdown";
import { errorText } from "../../core/notes";
import { api, describeDates, plain, type EventSummary } from "../../core/shared";
import { today } from "../../core/today";
import { Btn, Group, Meta, ROW } from "../../ui/bits";
import { Screen } from "../../ui/Screen";
import { TimelineViews } from "../../ui/TimelineViews";
import { size, useTheme } from "../../ui/theme";

const PAGE = 120;

export default function Timeline() {
  const p = useLocalSearchParams<{ all?: string; order?: string }>();
  const router = useRouter();
  const all = p.all === "1";
  const oldestFirst = p.order === "oldest";
  const min = all ? 1 : 3;
  const [shown, setShown] = useState(PAGE);
  const q = useQuery({
    queryKey: ["feed", min],
    queryFn: async () => {
      const now = today();
      const [past, coming] = await Promise.all([
        api.range({ from: "1900-01-01", to: now, min_importance: min, lanes: [] }),
        api.range({ from: addDays(now, 1), to: addDays(now, 730), min_importance: 1, lanes: [] }),
      ]);
      const upcoming = coming.filter((e) => (e.start ?? "") > now);
      const counts = await api.taskCounts(upcoming.map((e) => e.id)).catch(() => ({} as Record<string, number>));
      return { past, upcoming, counts };
    },
    placeholderData: (prev) => prev,
  });
  const d = q.data;
  const list = d ? (oldestFirst ? d.past : [...d.past].reverse()) : [];
  return (
    <Screen title="Timeline">
      <TimelineViews at="list" />
      {q.error ? <View style={{ gap: 6 }}><Meta>{errorText(q.error)}</Meta><Btn text="Retry" onPress={() => void q.refetch()} /></View> : null}
      {!d && q.isPending ? <Meta>Loading…</Meta> : null}
      {d ? (
        <>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Meta>{d.past.length} {d.past.length === 1 ? "event" : "events"}</Meta>
            <Btn text="Add event" tone="primary" onPress={() => router.push("/event/new")} />
            <Btn text={oldestFirst ? "Oldest first ⇅" : "Newest first ⇅"} onPress={() => router.setParams({ order: oldestFirst ? undefined : "oldest" })} />
          </View>
          {!all ? <Meta>Smaller details (importance under 3), like individual flights, are hidden. <Text role="button" onPress={() => router.setParams({ all: "1" })} style={{ textDecorationLine: "underline" }}>Show everything</Text></Meta> : null}
          {d.upcoming.length ? (
            <View><Group title="Coming up" />{d.upcoming.map((e) => <Item key={e.id} e={e} tasks={d.counts[e.id] ?? 0} />)}</View>
          ) : null}
          {byYear(list.slice(0, shown)).map((g) => (
            <View key={g.year}><Group title={g.year} />{g.events.map((e) => <Item key={e.id} e={e} />)}</View>
          ))}
          {list.length > shown ? <Btn text={`Show ${Math.min(PAGE, list.length - shown)} more`} onPress={() => setShown((n) => n + PAGE)} /> : null}
          {!list.length && !d.upcoming.length ? <Meta>No events at this level of detail.</Meta> : null}
        </>
      ) : null}
    </Screen>
  );
}

function Item({ e, tasks = 0 }: { e: EventSummary; tasks?: number }) {
  const t = useTheme();
  const look = laneLook(useLanes(), e.lane, t.lanes);
  const fuzzy = e.start_precision !== "day";
  return (
    <View role="listitem" style={{ borderLeftWidth: 3, borderLeftColor: look.color, borderStyle: fuzzy ? "dashed" : "solid", paddingLeft: 10, paddingVertical: 6, marginVertical: 2, gap: 2 }}>
      <Meta>{look.label} · {describeDates(e)}{tasks ? ` · ${tasks} open task${tasks === 1 ? "" : "s"}` : ""}</Meta>
      <Link href={entryPath("event", e.id) as never} {...ROW} style={{ color: t.ink, fontSize: size.body, fontWeight: "500" }}>{plain(e.title)}</Link>
      {e.summary ? <Text numberOfLines={2} style={{ color: t.ink2, fontSize: size.small }}>{plain(e.summary)}</Text> : null}
    </View>
  );
}
