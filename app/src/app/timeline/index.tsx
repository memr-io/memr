// The timeline as a list: events by year (newest first, or oldest), with what is coming up on top, faded and in the same order. Auto detail leaves out the
// small things (importance under 3, like single flights); ?all=1 shows everything.
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Text, View } from "react-native";
import { addDays, byYear } from "../../core/feed";
import { shownEvents } from "../../core/lane-filter";
import { useLanes } from "../../core/lanes";
import { errorText } from "../../core/notes";
import { api } from "../../core/shared";
import { today } from "../../core/today";
import { Btn, Group, Meta } from "../../ui/bits";
import { usePhone } from "../../ui/phone";
import { PhoneFeed } from "../../ui/PhoneFeed";
import { useTimelineView } from "../../ui/timeline-view";
import { EventRow as Item } from "../../ui/EventRow";
import { LanePicker, useLanesOff } from "../../ui/LanePicker";
import { Screen } from "../../ui/Screen";
import { TimelineViews } from "../../ui/TimelineViews";
import { Busy } from "../../ui/Busy";

const PAGE = 120;

export default function Timeline() {
  const p = useLocalSearchParams<{ all?: string; order?: string }>();
  const router = useRouter();
  const phone = usePhone();
  const view = useTimelineView();
  const all = phone ? view.all : p.all === "1";
  const oldestFirst = phone ? view.oldestFirst : p.order === "oldest";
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
  const lanes = useLanes();
  const off = useLanesOff();
  const loaded = q.data;
  // the lanes hidden in Settings and those turned off in the picker stay out
  const d = loaded && { ...loaded, past: shownEvents(loaded.past, lanes, off), upcoming: shownEvents(loaded.upcoming, lanes, off) };
  if (phone) {
    return <PhoneFeed past={d?.past ?? []} upcoming={d?.upcoming ?? []} counts={d?.counts ?? {}} oldestFirst={oldestFirst} loading={q.isPending} error={q.error ? errorText(q.error) : null} />;
  }
  const list = d ? (oldestFirst ? d.past : [...d.past].reverse()) : [];
  return (
    <Screen title="Timeline">
      <TimelineViews at="list" />
      <LanePicker lanes={lanes} seen={loaded ? [...loaded.past, ...loaded.upcoming].map((e) => e.lane) : []} />
      {q.error ? <View style={{ gap: 6 }}><Meta>{errorText(q.error)}</Meta><Btn text="Retry" onPress={() => void q.refetch()} /></View> : null}
      {!d && q.isPending ? <Busy /> : null}
      {d ? (
        <>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Meta>{d.past.length} {d.past.length === 1 ? "event" : "events"}</Meta>
            <Btn text="Add event" tone="primary" onPress={() => router.push("/event/new")} />
            <Btn text={oldestFirst ? "Oldest first ⇅" : "Newest first ⇅"} onPress={() => router.setParams({ order: oldestFirst ? undefined : "oldest" })} />
          </View>
          {!all ? <Meta>Smaller details (importance under 3), like individual flights, are hidden. <Text role="button" onPress={() => router.setParams({ all: "1" })} style={{ textDecorationLine: "underline" }}>Show everything</Text></Meta> : null}
          {/* what is coming up runs the same way as the years below (newest first by default), and is drawn a little faded:
              it has not happened yet */}
          {d.upcoming.length ? (
            <View>
              <Group title="Coming up" />
              <View role="list" aria-label="Coming up" style={{ opacity: 0.7 }}>
                {(oldestFirst ? d.upcoming : [...d.upcoming].reverse()).map((e) => <Item key={e.id} e={e} tasks={d.counts[e.id] ?? 0} />)}
              </View>
            </View>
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
