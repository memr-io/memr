// One event as a row of a list: a bar in its lane's color (dashed when the day is not known, or the row is a day inside it), its lane and dates, its title as a
// link, and its summary. The timeline's list and its calendar both use it. A work ticket (a to-do on the timeline) links to
// the to-do, says its status, and shows its log in place.
import { useQuery } from "@tanstack/react-query";
import { Link } from "expo-router";
import { useState } from "react";
import { Text, View } from "react-native";
import { laneLook, useLanes } from "../core/lanes";
import { entryPath } from "../core/markdown";
import { errorText } from "../core/notes";
import { api, describeDates, localStamps, plain, type EventSummary } from "../core/shared";
import { Btn, ROW } from "./bits";
import { Markdown } from "./Markdown";
import { size, useTheme } from "./theme";

const TODO_STATUS: Record<string, string> = { open: "open", in_progress: "in progress", done: "done" };

/** `continuing`: the row stands for a day inside the event, not its start (the calendar's day list): the bar is dashed. */
export function EventRow({ e, tasks = 0, continuing = false }: { e: EventSummary; tasks?: number; continuing?: boolean }) {
  const t = useTheme();
  const look = laneLook(useLanes(), e.lane, t);
  const ticket = e.kind === "todo";
  const fuzzy = e.start_precision !== "day" || continuing;
  const [logShown, setLogShown] = useState(false);
  const what = ticket ? `to-do, ${TODO_STATUS[e.todo_status ?? "open"] ?? e.todo_status} · ${describeDates(e)}` : describeDates(e);
  return (
    <View role="listitem" style={{ borderLeftWidth: 3, borderLeftColor: look.color, borderStyle: fuzzy ? "dashed" : "solid", paddingLeft: 10, paddingVertical: 6, marginVertical: 2, gap: 2 }}>
      <Text style={{ color: t.muted, fontSize: size.small }}>{look.label} · {what}{tasks ? ` · ${tasks} open task${tasks === 1 ? "" : "s"}` : ""}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Link href={entryPath(ticket ? "todo" : "event", e.id) as never} {...ROW} style={{ color: t.ink, fontSize: size.body, fontWeight: "500" }}>{plain(e.title)}</Link>
        {ticket && e.log_id ? <Btn text={logShown ? "Hide log" : "Log"} label={`${logShown ? "Hide" : "Show"} the log of ${plain(e.title)}`} onPress={() => setLogShown((x) => !x)} /> : null}
      </View>
      {e.summary ? <Text numberOfLines={2} style={{ color: t.ink2, fontSize: size.small }}>{plain(e.summary)}</Text> : null}
      {ticket && e.log_id && logShown ? <TicketLog id={e.log_id} /> : null}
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
