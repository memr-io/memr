// One to-do in a list: done box, title, who, due, what it unlocks, where it sits; its claim, its blockers, a decision if its event passed.
import { StyleSheet, Text, View } from "react-native";
import { ago, plain, startOf, type NoteRow, type NotesView } from "../core/shared";
import type { useTodoActions } from "../core/notes";
import { Btn, EntryLink, Meta, Tag, WhoTag } from "./bits";
import { Check } from "./Check";
import { useTheme } from "./theme";

type Actions = ReturnType<typeof useTodoActions>;

export function TodoRow({ r, v, act }: { r: NoteRow; v: NotesView; act: Actions }) {
  const t = useTheme();
  const done = r.status === "done" || r.status === "archived";
  const late = !done && r.status !== "expired" && r.due != null && r.due < v.today;
  const start = startOf(r);
  const later = !done && start != null && start > v.today;
  const unlocks = done ? 0 : v.unlocks.get(r.id) ?? 0;
  const blockers = r.blocked_by ?? [];
  const where = r.project && r.project.id !== v.scope?.id ? r.project : null;
  return (
    <View role="listitem" style={[styles.row, { borderBottomColor: t.grid }]}>
      <Check checked={done} onChange={(d) => act.setDone(r, d)} label={`Done: ${plain(r.name)}`} disabled={act.pending} />
      <View style={styles.body}>
        <View style={styles.line}>
          <Text style={[{ color: done ? t.muted : t.ink }, done && styles.struck]}><EntryLink id={r.id} kind="todo" row>{plain(r.name)}</EntryLink></Text>
          {r.status === "expired" && <Tag text="expired" tone="danger" />}
          {r.assignee ? <WhoTag name={r.assignee} /> : null}
          {later ? <Tag text={`starts ${start}`} tone="muted" /> : null}
          {r.due ? <Tag text={`${late ? "overdue" : "due"} ${r.due}`} tone={late ? "danger" : "muted"} /> : null}
          {unlocks ? <Tag text={`unlocks ${unlocks}`} tone="accent" /> : null}
          {where ? <EntryLink id={where.id} kind={where.kind === "event" ? "event" : "project"}><Text style={{ color: t.muted, fontSize: 13 }}>{plain(where.name)}</Text></EntryLink> : null}
        </View>
        {r.status === "in_progress" && r.claimed ? (
          <View style={styles.line}>
            <Tag text={`${r.claimed.by || "someone"} · ${ago(r.claimed.at)}`} tone={r.claimed.stale ? "danger" : "accent"} />
            {r.claimed.stale ? <Meta>No sign of life for {ago(r.claimed.seen ?? r.claimed.at)}: it probably stopped.</Meta> : null}
            <Btn text="Release" onPress={() => act.release(r)} disabled={act.pending} />
          </View>
        ) : null}
        {r.status === "expired" ? (
          <View style={styles.line}>
            <Meta>Event passed</Meta>
            <Btn text="Done" onPress={() => act.decide(r, "done")} />
            <Btn text="Archive" onPress={() => act.decide(r, "archive")} />
            <Btn text="Delete" tone="danger" onPress={() => act.remove(r.id)} />
          </View>
        ) : null}
        {blockers.length ? (
          <View style={styles.line}>
            <Meta>Waiting on</Meta>
            {blockers.slice(0, 2).map((b) => <EntryLink key={b.id} id={b.id} kind="todo"><Text style={{ color: t.ink2, fontSize: 13 }}>{plain(b.name)}</Text></EntryLink>)}
            {blockers.length > 2 ? <Meta>and {blockers.length - 2} more</Meta> : null}
          </View>
        ) : null}
        {r.tags?.length ? <Meta>{r.tags.join(" · ")}</Meta> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: 10, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  body: { flex: 1, gap: 4 },
  line: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  struck: { textDecorationLine: "line-through" },
});
