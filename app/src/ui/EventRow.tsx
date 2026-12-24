// One event as a row of a list: a bar in its lane's color (dotted when it is still to come; dashed when the day is not known, or the row is a day inside it), its lane and dates, its title as a
// link, and its summary. The timeline's list and its calendar both use it. A work ticket (a to-do on the timeline) links to
// the to-do, says its status, and shows its log in place.
import { useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Svg, { Line } from "react-native-svg";
import { laneLook, useLanes } from "../core/lanes";
import { entryPath } from "../core/markdown";
import { niceDates } from "../core/nice-dates";
import { errorText } from "../core/notes";
import { today } from "../core/today";
import { api, describeDates, localStamps, plain, type EventSummary } from "../core/shared";
import { Btn, PressRow, ROW } from "./bits";
import { Markdown } from "./Markdown";
import { usePhone } from "./phone";
import { size, useTheme } from "./theme";

const TODO_STATUS: Record<string, string> = { open: "open", in_progress: "in progress", done: "done" };

/** `continuing`: the row stands for a day inside the event, not its start (the calendar's day list): the bar is dashed.
 *  `inYear`: the year the row is listed under, not said again. */
export function EventRow({ e, tasks = 0, continuing = false, inYear }: { e: EventSummary; tasks?: number; continuing?: boolean; inYear?: string }) {
  const router = useRouter();
  const phone = usePhone();
  const t = useTheme();
  const look = laneLook(useLanes(), e.lane, t);
  const ticket = e.kind === "todo";
  const bar = (e.start ?? "") > today() ? "dotted" : e.start_precision !== "day" || continuing ? "dashed" : "solid";
  const [logShown, setLogShown] = useState(false);
  const what = ticket ? `to-do, ${TODO_STATUS[e.todo_status ?? "open"] ?? e.todo_status} · ${describeDates(e)}` : describeDates(e);
  const counted = tasks ? ` · ${tasks} open task${tasks === 1 ? "" : "s"}` : "";
  // the phone app: what happened first, then when; the whole row opens it
  if (phone) {
    return (
      <View role="listitem">
        <PressRow onPress={() => router.push(entryPath(ticket ? "todo" : "event", e.id) as never)} style={{ flexDirection: "row", gap: 12, paddingVertical: 9 }}>
          <Bar color={look.color} kind={bar} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: t.ink, fontSize: size.body, lineHeight: 21, fontWeight: "600" }}>{plain(e.title)}</Text>
            <Text style={{ color: t.muted, fontSize: size.small }}>{niceDates(e, inYear)} · {look.label}{ticket ? ` · to-do, ${TODO_STATUS[e.todo_status ?? "open"] ?? e.todo_status}` : ""}{counted}</Text>
            {e.summary ? <Text numberOfLines={2} style={{ color: t.ink2, fontSize: 14, lineHeight: 19 }}>{plain(e.summary)}</Text> : null}
          </View>
        </PressRow>
      </View>
    );
  }
  return (
    <View role="listitem" style={{ borderLeftWidth: 3, borderLeftColor: look.color, borderStyle: bar, paddingLeft: 10, paddingVertical: 6, marginVertical: 2, gap: 2 }}>
      <Text style={{ color: t.muted, fontSize: size.small }}>{look.label} · {what}{counted}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Link href={entryPath(ticket ? "todo" : "event", e.id) as never} {...ROW} style={{ color: t.ink, fontSize: size.body, fontWeight: "500" }}>{plain(e.title)}</Link>
        {ticket && e.log_id ? <Btn text={logShown ? "Hide log" : "Log"} label={`${logShown ? "Hide" : "Show"} the log of ${plain(e.title)}`} onPress={() => setLogShown((x) => !x)} /> : null}
      </View>
      {e.summary ? <Text numberOfLines={2} style={{ color: t.ink2, fontSize: size.small }}>{plain(e.summary)}</Text> : null}
      {ticket && e.log_id && logShown ? <TicketLog id={e.log_id} /> : null}
    </View>
  );
}

/** The bar beside a row in the phone app. Dots and dashes are drawn: iOS draws a border on one side solid, whatever its style. */
function Bar({ color, kind }: { color: string; kind: "solid" | "dashed" | "dotted" }) {
  if (kind === "solid") return <View style={{ width: 3, borderRadius: 2, backgroundColor: color }} />;
  return (
    <View style={{ width: 3 }}>
      <Svg style={StyleSheet.absoluteFill} width="100%" height="100%">
        <Line x1={1.5} x2={1.5} y1={kind === "dotted" ? 1.5 : 0} y2="100%" stroke={color} strokeWidth={3} strokeDasharray={kind === "dotted" ? "0.01 6" : "7 4"} strokeLinecap={kind === "dotted" ? "round" : "butt"} />
      </Svg>
    </View>
  );
}

/** A ticket's log, read when it is opened: its lines, newest last, as written. */
export function TicketLog({ id }: { id: string }) {
  const t = useTheme();
  const q = useQuery({ queryKey: ["entity", id], queryFn: () => api.entity(id) });
  if (q.error) return <Text style={{ color: t.danger, fontSize: size.small }}>{errorText(q.error)}</Text>;
  if (!q.data) return <Text style={{ color: t.muted, fontSize: size.small }}>Loading the log…</Text>;
  return (
    <View role="region" aria-label="Log" style={{ paddingTop: 4 }}>
      {q.data.detail ? <Markdown text={localStamps(q.data.detail)} compact /> : <Text style={{ color: t.muted, fontSize: size.small }}>Nothing logged yet.</Text>}
    </View>
  );
}
