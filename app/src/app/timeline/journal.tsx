// The journal: small daily history, newest day first, with a box on top to add to today. The timeline's list, its graph and search leave
// these entries out until one is made important. The last three months load first; "Show older" reads the rest.
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { View } from "react-native";
import { addDays } from "../../core/feed";
import { byDay } from "../../core/journal";
import { niceDate } from "../../core/nice-dates";
import { api } from "../../core/shared";
import { today } from "../../core/today";
import { Btn, Group, Meta } from "../../ui/bits";
import { Busy } from "../../ui/Busy";
import { JournalBox, JournalRow } from "../../ui/Journal";
import { NotLoaded } from "../../ui/NotLoaded";
import { usePhone } from "../../ui/phone";
import { Screen } from "../../ui/Screen";
import { TimelineViews } from "../../ui/TimelineViews";

const RECENT = 92;

export default function Journal() {
  const phone = usePhone();
  const now = today();
  const [all, setAll] = useState(false);
  const from = all ? "1900-01-01" : addDays(now, -RECENT);
  const q = useQuery({
    queryKey: ["journal", from, now],
    queryFn: () => api.range({ from, to: addDays(now, 1), min_importance: 0, lanes: [] }),
    placeholderData: keepPreviousData,
  });
  const days = byDay(q.data ?? []);
  const name = (d: string) => (d === now ? "Today" : d === addDays(now, -1) ? "Yesterday" : niceDate(d));
  return (
    <Screen title="Timeline" bare={phone}>
      {phone ? null : <TimelineViews at="journal" />}
      <JournalBox day={now} placeholder="What happened today?" />
      {q.error ? <NotLoaded error={q.error} onRetry={() => void q.refetch()} over={!!q.data} /> : null}
      {!q.data && q.isPending ? <Busy /> : null}
      {days.map((d) => (
        <View key={d.day}>
          <Group title={name(d.day)} />
          <View role="list" aria-label={`Journal, ${name(d.day)}`}>{d.events.map((e) => <JournalRow key={e.id} e={e} />)}</View>
        </View>
      ))}
      {q.data && !days.length ? <Meta>{all ? "Nothing in your journal yet." : "Nothing in your journal in the last three months."}</Meta> : null}
      {q.data ? <Meta>Small things you did, kept out of the timeline and search until you make one important. Your assistant can add to it too: "journal: took the dog to the lake".</Meta> : null}
      {q.data && !all ? <View style={{ flexDirection: "row" }}><Btn text="Show older" onPress={() => setAll(true)} /></View> : null}
    </Screen>
  );
}
