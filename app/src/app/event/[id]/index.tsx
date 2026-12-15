// One event: lane, dates, what it says, who and what it links to, what is inside it, its tasks, and what mentions it.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Linking, Platform, Text, TextInput, View } from "react-native";
import { errorText } from "../../../core/notes";
import { entryPath } from "../../../core/markdown";
import { ApiError, ago, api, describeDates, plain, withStatus, type EventDetail, type EventExtra, type TaskRow } from "../../../core/shared";
import { Btn, Group, Meta, Tag, WhoTag } from "../../../ui/bits";
import { Check } from "../../../ui/Check";
import { Backlinks, EventRows, LaneChip, Notice } from "../../../ui/entry-bits";
import { Markdown } from "../../../ui/Markdown";
import { Picture } from "../../../ui/Picture";
import { Screen } from "../../../ui/Screen";
import { useSay } from "../../../ui/status";
import { radius, useTheme } from "../../../ui/theme";

export default function EventPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const router = useRouter();
  const q = useQuery({ queryKey: ["event", id], queryFn: () => api.event(id) });
  const act = useEventActions(id);
  const e = q.data;
  if (q.error) {
    const gone = q.error instanceof ApiError && q.error.status === 404;
    return <Screen title={gone ? "Not found" : "Couldn't load the event"}><Meta>{gone ? "This event no longer exists." : errorText(q.error)}</Meta>{gone ? null : <Btn text="Retry" onPress={() => void q.refetch()} />}</Screen>;
  }
  if (!e) return <Screen title="…"><Meta>Loading…</Meta></Screen>;
  const flag = e.meta?.needs_detail as { question?: string } | undefined;
  return (
    <Screen title={plain(e.title)}>
      <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
        <LaneChip lane={e.lane} />
        {e.sensitive ? <Tag text="sensitive" /> : null}
        {(e as { private?: boolean }).private ? <Tag text="private" /> : null}
      </View>
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <Btn text="Edit" onPress={() => router.push(`/event/${encodeURIComponent(e.id)}/edit` as never)} />
        <Btn text="Add inside" onPress={() => router.push(`/event/new?parent=${encodeURIComponent(e.id)}&lane=${encodeURIComponent(e.lane)}` as never)} />
      </View>
      <Text style={{ color: t.ink2 }}>{describeDates(e.spans ? e : e.effective ?? e)}</Text>
      <ExtraInfo id={e.id} />
      {e.date_status === "needs_date" ? <Notice><Text style={{ color: t.ink }}>Dates are approximate.</Text><Btn text="Good enough" onPress={() => act.markDate("good_enough")} /></Notice> : null}
      {/* settled, so a quiet line rather than a highlighted box that asks for attention */}
      {e.date_status === "good_enough" ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Meta>Approximate dates, marked good enough.</Meta><Btn text="Flag again" onPress={() => act.markDate("needs_date")} />
        </View>
      ) : null}
      {flag ? <Notice><Text style={{ color: t.ink }}>Needs more detail: {flag.question ?? ""}</Text><Btn text="Detail is in" onPress={act.unflag} /></Notice> : null}
      <Picture id={e.id} meta={e.meta} />
      {e.summary ? <Markdown text={e.summary} mentions={e.mentions} compact /> : null}
      {e.detail ? <Markdown text={e.detail} mentions={e.mentions} /> : null}
      {e.links.length ? (
        <View role="list">
          {e.links.map((l) => (
            <View role="listitem" key={`${l.role}:${l.entity_id}`} style={{ flexDirection: "row", gap: 8, paddingVertical: 2 }}>
              <Meta>{l.role}</Meta>
              <Link href={entryPath("person", l.entity_id) as never} style={{ color: t.accent }}>{l.name}</Link>
            </View>
          ))}
        </View>
      ) : null}
      {e.children.length ? <View><Group title="Inside this" /><EventRows events={e.children} /></View> : null}
      <Tasks e={e} act={act} />
      <Backlinks items={e.backlinks} />
      <Meta>Confidence: {e.confidence}{e.source ? ` · Source: ${e.source}` : ""}</Meta>
    </Screen>
  );
}

/** The reader's locale (the browser's or the phone's language), which the extra lines may use for numbers and units. */
function readerLocale(): string | undefined {
  const nav = (globalThis as { navigator?: { language?: string } }).navigator?.language;
  return nav || Intl.DateTimeFormat().resolvedOptions().locale || undefined;
}

/** Extra lines the service adds to this event, if any, with their credit. Asked apart from the event, and quietly: a
 * card that has none, or whose lines could not be had, looks as it always did. */
function ExtraInfo({ id }: { id: string }) {
  const t = useTheme();
  const q = useQuery({ queryKey: ["event-extra", id], queryFn: () => api.eventExtra(id, readerLocale()), retry: false, staleTime: 10 * 60_000 });
  const x: EventExtra | undefined = q.data;
  if (!x?.lines?.length) return null;
  return (
    <View aria-label="More about this event" style={{ gap: 2 }}>
      {x.lines.map((line, i) => <Text key={i} style={{ color: t.ink2 }}>{line}</Text>)}
      {x.credit?.length ? (
        <Meta>
          {x.credit.map((c, i) => {
            const sep = i ? " · " : "";
            if (!c.url) return <Text key={i}>{sep}{c.text}</Text>;
            const url = c.url;
            // react-native-web draws href/hrefAttrs as a real <a target="_blank" rel="noopener">; a phone opens the URL itself.
            const web = Platform.OS === "web" ? { href: url, hrefAttrs: { target: "_blank", rel: "noopener noreferrer" } } : {};
            return <Text key={i}>{sep}<Text role="link" {...(web as object)} onPress={Platform.OS === "web" ? undefined : () => void Linking.openURL(url)} style={{ textDecorationLine: "underline" }}>{c.text}</Text></Text>;
          })}
        </Meta>
      ) : null}
    </View>
  );
}

function useEventActions(id: string) {
  const qc = useQueryClient();
  const say = useSay();
  const m = useMutation({
    mutationFn: (f: () => Promise<string>) => f(),
    onSuccess: (text) => say(text),
    onError: (err) => say(errorText(err), true),
    onSettled: () => qc.invalidateQueries(),
  });
  return {
    pending: m.isPending,
    markDate: (to: "good_enough" | "needs_date") => m.mutate(async () => { await api.markDate(id, to); return to === "good_enough" ? "Marked good enough" : "Flagged"; }),
    unflag: () => m.mutate(async () => { await api.flagDetail(id, null); return "Flag cleared"; }),
    setTask: (task: TaskRow, done: boolean) => m.mutate(async () => {
      const meta = (await api.entity(task.id)).meta as Record<string, unknown>;
      await api.editEntity(task.id, { meta: withStatus(meta, done ? "done" : "open") });
      return done ? "Done" : "Reopened";
    }),
    addTask: (name: string, due: string) => m.mutate(async () => {
      const { id: tid } = await api.addEntity({ kind: "todo", name, meta: { status: "open", ...(due ? { due } : {}) } });
      await api.editEntity(tid, { project: id } as never);
      return "Task added";
    }),
  };
}

function Tasks({ e, act }: { e: EventDetail; act: ReturnType<typeof useEventActions> }) {
  const t = useTheme();
  const [name, setName] = useState("");
  const [due, setDue] = useState("");
  const tasks = e.tasks ?? [];
  const span = e.effective ?? e;
  const ranged = !!span.end && span.end !== span.start;
  const expired = tasks.filter((x) => x.status === "expired").length;
  const open = tasks.filter((x) => x.status === "open" || x.status === "in_progress" || x.status === "expired").length;
  const add = () => {
    if (!name.trim()) return;
    if (ranged && !/^\d{4}-\d{2}-\d{2}$/.test(due)) return;
    act.addTask(name.trim(), due);
    setName(""); setDue("");
  };
  const input = { color: t.ink, borderColor: t.grid, backgroundColor: t.surface, borderWidth: 1, borderRadius: radius, paddingHorizontal: 10, paddingVertical: 6 };
  return (
    <View style={{ gap: 4 }}>
      <Group title="Tasks" count={tasks.length ? open : undefined} hint={tasks.length ? "open" : undefined} />
      {expired ? <Notice><Text style={{ color: t.ink }}>{expired === 1 ? "1 task was" : `${expired} tasks were`} never finished and this event has passed. Mark each done, or archive or delete it from To-dos.</Text></Notice> : null}
      {tasks.length ? (
        <View role="list">
          {tasks.map((x) => {
            const done = x.status === "done" || x.status === "archived";
            return (
              <View role="listitem" key={x.id} style={{ flexDirection: "row", gap: 8, alignItems: "center", flexWrap: "wrap", paddingVertical: 4 }}>
                <Check checked={done} onChange={(d) => act.setTask(x, d)} label={`Done: ${plain(x.name)}`} disabled={act.pending} />
                <Link href={entryPath("todo", x.id) as never} style={{ color: done ? t.muted : t.ink, textDecorationLine: done ? "line-through" : "none" }}>{plain(x.name)}</Link>
                {x.status === "expired" ? <Tag text="expired" tone="danger" /> : null}
                {x.status === "in_progress" && x.claimed ? <Tag text={`${x.claimed.by || "someone"} · ${ago(x.claimed.at)}`} tone={x.claimed.stale ? "danger" : "accent"} /> : null}
                {x.assignee ? <WhoTag name={x.assignee} /> : null}
                {x.due ? <Tag text={`due ${x.due}`} /> : null}
              </View>
            );
          })}
        </View>
      ) : <Meta>No tasks yet.</Meta>}
      <View role="form" aria-label="Add a task" style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <TextInput value={name} onChangeText={setName} onSubmitEditing={add} placeholder="Add a task…" placeholderTextColor={t.muted} aria-label="Task" style={[input, { flex: 1, minWidth: 160 }]} />
        <TextInput value={due} onChangeText={setDue} onSubmitEditing={add} placeholder={ranged ? "Due (YYYY-MM-DD)" : "Due (optional)"} placeholderTextColor={t.muted} aria-label="Due date" style={[input, { width: 150 }]} />
        <Btn text="Add" tone="primary" onPress={add} />
      </View>
      {ranged ? <Meta>This event runs {describeDates(span)}: pick the day the task is due.</Meta> : null}
    </View>
  );
}
