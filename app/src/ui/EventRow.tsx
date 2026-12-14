// One event as a row of a list: a bar in its lane's color (dashed when the day is not known), its lane and dates, its title as a
// link, and its summary. The timeline's list and its calendar both use it.
import { Link } from "expo-router";
import { Text, View } from "react-native";
import { laneLook, useLanes } from "../core/lanes";
import { entryPath } from "../core/markdown";
import { describeDates, plain, type EventSummary } from "../core/shared";
import { ROW } from "./bits";
import { size, useTheme } from "./theme";

export function EventRow({ e, tasks = 0 }: { e: EventSummary; tasks?: number }) {
  const t = useTheme();
  const look = laneLook(useLanes(), e.lane, t.lanes);
  const fuzzy = e.start_precision !== "day";
  return (
    <View role="listitem" style={{ borderLeftWidth: 3, borderLeftColor: look.color, borderStyle: fuzzy ? "dashed" : "solid", paddingLeft: 10, paddingVertical: 6, marginVertical: 2, gap: 2 }}>
      <Text style={{ color: t.muted, fontSize: size.small }}>{look.label} · {describeDates(e)}{tasks ? ` · ${tasks} open task${tasks === 1 ? "" : "s"}` : ""}</Text>
      <Link href={entryPath("event", e.id) as never} {...ROW} style={{ color: t.ink, fontSize: size.body, fontWeight: "500" }}>{plain(e.title)}</Link>
      {e.summary ? <Text numberOfLines={2} style={{ color: t.ink2, fontSize: size.small }}>{plain(e.summary)}</Text> : null}
    </View>
  );
}
