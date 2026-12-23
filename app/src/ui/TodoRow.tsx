// One to-do in a list: done box, title, who, due, what it unlocks, where it sits; its claim, its blockers, a decision if its event passed.
import { useRouter } from "expo-router";
import { memo, useEffect, useState, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { entryPath } from "../core/markdown";
import { dueWords, niceDate } from "../core/nice-dates";
import { ago, cap, plain, startOf, whoColor, type NoteRow, type NotesView } from "../core/shared";
import type { useTodoActions } from "../core/notes";
import { Btn, EntryLink, Meta, PressRow, Tag, WhoTag } from "./bits";
import { Check } from "./Check";
import { touch, usePhone } from "./phone";
import { size, useTheme } from "./theme";

type Actions = ReturnType<typeof useTodoActions>;

export function TodoRow(p: { r: NoteRow; v: NotesView; act: Actions }) {
  return usePhone() ? <PhoneTodoRow r={p.r} today={p.v.today} unlocks={p.v.unlocks.get(p.r.id) ?? 0} inside={p.v.scope?.id} act={p.act} /> : <PageTodoRow {...p} />;
}

/** The phone app's box, title and line of facts: the box ticks at once (the list is read again behind it), the rest opens the to-do. */
export function PhoneTodo({ id, name, done, facts, onDone, children, right, indent = 0 }: { id: string; name: string; done: boolean; facts: ({ text: string; color?: string } | null | false | undefined | 0 | "")[]; onDone: (done: boolean) => void; children?: ReactNode; right?: ReactNode; indent?: number }) {
  const t = useTheme();
  const router = useRouter();
  const [ticked, setTicked] = useState<boolean | null>(null);
  // what the list says wins once it is read again; a save that failed leaves it as it was, so the tick goes after a while
  useEffect(() => setTicked(null), [done]);
  useEffect(() => { if (ticked === null) return; const id = setTimeout(() => setTicked(null), 6000); return () => clearTimeout(id); }, [ticked]);
  const on = ticked ?? done;
  const said = facts.filter((x): x is { text: string; color?: string } => !!x);
  return (
    <View role="listitem" style={[styles.phoneRow, { borderBottomColor: t.grid, paddingLeft: touch.pad + indent }]}>
      <View style={{ paddingTop: 11 }}><Check checked={on} onChange={(d) => { setTicked(d); onDone(d); }} label={`Done: ${plain(name)}`} /></View>
      <View style={{ flex: 1 }}>
        <PressRow onPress={() => router.push(entryPath("todo", id) as never)} style={styles.phoneBody}>
          <Text style={{ color: on ? t.muted : t.ink, fontSize: size.body, lineHeight: 22, textDecorationLine: on ? "line-through" : "none" }}>{plain(name)}</Text>
          {said.length ? (
            <Text numberOfLines={2} style={{ color: t.muted, fontSize: size.small, lineHeight: 18 }}>
              {said.map((x, i) => <Text key={i}>{i ? " · " : ""}<Text style={x.color ? { color: x.color, fontWeight: "500" } : undefined}>{x.text}</Text></Text>)}
            </Text>
          ) : null}
        </PressRow>
        {children ? <View style={styles.phoneMore}>{children}</View> : null}
      </View>
      {right}
    </View>
  );
}

/** The phone app's row, drawn again only when something it shows changes: a list of them is long. `inside`: the page whose to-dos these are. */
export const PhoneTodoRow = memo(function PhoneTodoRow({ r, today, unlocks: waiting, inside, act }: { r: NoteRow; today: string; unlocks: number; inside?: string; act: Actions }) {
  const t = useTheme();
  const done = r.status === "done" || r.status === "archived";
  const late = !done && r.status !== "expired" && r.due != null && r.due < today;
  const start = startOf(r);
  const unlocks = done ? 0 : waiting;
  const blockers = r.blocked_by ?? [];
  const more = r.status === "expired" ? (
    <>
      <Btn text="Done" onPress={() => act.decide(r, "done")} />
      <Btn text="Archive" onPress={() => act.decide(r, "archive")} />
      <Btn text="Delete" tone="danger" onPress={() => act.remove(r.id)} />
    </>
  ) : r.status === "in_progress" && r.claimed ? (
    <>
      <Text style={{ flex: 1, color: r.claimed.stale ? t.danger : t.muted, fontSize: size.small }}>
        {r.claimed.by || "Someone"} has it, for {ago(r.claimed.at)}{r.claimed.stale ? `. No sign of life for ${ago(r.claimed.seen ?? r.claimed.at)}: it probably stopped.` : ""}
      </Text>
      <Btn text="Release" onPress={() => act.release(r)} disabled={act.pending} />
    </>
  ) : null;
  return (
    <PhoneTodo id={r.id} name={r.name} done={done} onDone={(d) => act.setDone(r, d)} facts={[
      r.status === "expired" && { text: "Event passed", color: t.danger },
      r.due && { text: dueWords(r.due, today), color: late ? t.danger : r.due === today && !done ? t.accent : undefined },
      r.assignee && { text: cap(r.assignee), color: t.who[whoColor(r.assignee)] },
      !done && start && start > today && { text: `starts ${niceDate(start, today.slice(0, 4))}` },
      unlocks && { text: `unlocks ${unlocks}` },
      blockers.length && { text: `waiting on ${plain(blockers[0].name)}${blockers.length > 1 ? ` and ${blockers.length - 1} more` : ""}` },
      r.project && r.project.id !== inside && { text: plain(r.project.name) },
      ...(r.tags ?? []).map((x) => ({ text: `#${x}` })),
    ]}>{more}</PhoneTodo>
  );
});

function PageTodoRow({ r, v, act }: { r: NoteRow; v: NotesView; act: Actions }) {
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
  phoneRow: { flexDirection: "row", gap: 12, marginHorizontal: -touch.pad, borderBottomWidth: StyleSheet.hairlineWidth },
  phoneBody: { marginHorizontal: 0, marginLeft: -6, paddingLeft: 6, paddingRight: touch.pad, gap: 2, justifyContent: "center" },
  phoneMore: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingRight: touch.pad, paddingBottom: 12 },
  row: { flexDirection: "row", gap: 10, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  body: { flex: 1, gap: 4 },
  line: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  struck: { textDecorationLine: "line-through" },
});
