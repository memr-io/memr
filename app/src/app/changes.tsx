// Recent changes: every write, newest first; each can be undone (where the host offers it).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "expo-router";
import { Fragment, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { ACTION, kindOfId } from "../core/feed";
import { groupJournal, type ChangeRow } from "../core/journal";
import { entryPath } from "../core/markdown";
import { errorText } from "../core/notes";
import { api, caps, plain, type Change } from "../core/shared";
import { Btn, Group, Meta, PressRow, Tag } from "../ui/bits";
import { Disclosure } from "../ui/icons";
import { NotLoaded } from "../ui/NotLoaded";
import { touch, usePhone } from "../ui/phone";
import { Screen } from "../ui/Screen";
import { useSay } from "../ui/status";
import { radius, size, useTheme } from "../ui/theme";
import { Busy } from "../ui/Busy";

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export default function Changes() {
  const say = useSay();
  const qc = useQueryClient();
  const canUndo = caps().undo !== false;
  const q = useQuery({ queryKey: ["changes"], queryFn: () => api.changes(40) });
  const undo = useMutation({
    mutationFn: (n: number) => api.revert(n),
    onSuccess: () => say("Undone"),
    onError: (e) => say(errorText(e), true),
    onSettled: () => qc.invalidateQueries(),
  });
  const phone = usePhone();
  const t = useTheme();
  const router = useRouter();
  const row = (c: Change) => {
    const p = { c, canUndo, onUndo: () => undo.mutate(c.change), busy: undo.isPending };
    return phone ? <Row key={c.change} {...p} /> : <Card key={c.change} {...p} />;
  };
  const draw = (r: ChangeRow) => ("change" in r ? row(r.change) : <JournalGroup key={`journal-${dayOf(r.journal[0].at)}`} count={r.journal.length} day={dayOf(r.journal[0].at)}>{r.journal.map(row)}</JournalGroup>);
  const rows = groupJournal(q.data ?? [], dayOf);
  if (phone) {
    // under the day they were made on, as the day is what one looks for
    const days: { day: string; items: ChangeRow[] }[] = [];
    for (const r of rows) {
      const day = dayOf(("change" in r ? r.change : r.journal[0]).at);
      if (days.at(-1)?.day === day) days.at(-1)!.items.push(r); else days.push({ day, items: [r] });
    }
    return (
      <Screen title="Changes" actions={[{ label: "Search", icon: "search", onPress: () => router.push("/search") }]}>
        {q.error ? <NotLoaded error={q.error} onRetry={() => void q.refetch()} over={!!q.data} /> : null}
        {q.isPending ? <Busy /> : null}
        {q.data && !q.data.length ? <Text style={{ color: t.muted, fontSize: size.body, textAlign: "center", paddingTop: 48 }}>Nothing yet.</Text> : null}
        {days.map((d) => (
          <View key={d.day} role="list"><Group title={d.day} />{d.items.map(draw)}</View>
        ))}
        {canUndo && q.data?.length ? <Meta>Any change can be undone. If something was edited again since, undo that later change first.</Meta> : null}
      </Screen>
    );
  }
  return (
    <Screen title="Recent changes">
      <Meta>{canUndo ? "Every change applies at once, and any change can be undone. If something was edited again since, undo that later change first." : "Every change, newest first."}</Meta>
      {q.error ? <NotLoaded error={q.error} onRetry={() => void q.refetch()} over={!!q.data} /> : null}
      {q.isPending ? <Busy /> : null}
      {q.data && !q.data.length ? <Meta>Nothing yet.</Meta> : null}
      <View role="list" style={{ gap: 8 }}>
        {rows.map(draw)}
      </View>
    </Screen>
  );
}

const dayOf = (iso: string): string => {
  const d = new Date(iso), now = new Date(), was = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  return d.toDateString() === now.toDateString() ? "Today" : d.toDateString() === was.toDateString() ? "Yesterday"
    : d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
};
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** A day's new journal entries as one line that opens to show each. */
function JournalGroup({ count, day, children }: { count: number; day: string; children: ReactNode }) {
  const t = useTheme();
  const phone = usePhone();
  const [open, setOpen] = useState(false);
  return (
    <Fragment>
      <View role="listitem" style={phone ? { marginHorizontal: -touch.pad, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.grid } : { borderWidth: 1, borderColor: t.grid, borderRadius: radius, backgroundColor: t.surface }}>
        <Pressable role="button" aria-expanded={open} onPress={() => setOpen((x) => !x)}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: phone ? touch.target : undefined, paddingHorizontal: phone ? touch.pad : 10, paddingVertical: 10, opacity: pressed ? 0.6 : 1 })}>
          <Text style={{ color: t.ink, fontSize: phone ? size.body : undefined }}><Text style={{ color: t.muted }}>Added </Text>{count} journal entries{phone ? "" : <Text style={{ color: t.muted }}> · {day}</Text>}</Text>
          <Disclosure open={open} color={t.muted} />
        </Pressable>
      </View>
      {open ? children : null}
    </Fragment>
  );
}

/** The phone app's change: what was changed opens it, Undo is at the row's end. */
function Row({ c, canUndo, onUndo, busy }: { c: Change; canUndo: boolean; onUndo: () => void; busy: boolean }) {
  const t = useTheme();
  const router = useRouter();
  return (
    <View role="listitem" style={{ flexDirection: "row", marginHorizontal: -touch.pad, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.grid, opacity: c.reverted ? 0.55 : 1 }}>
      <View style={{ flex: 1, paddingBottom: 8 }}>
        {c.entries.map((e) => {
          const words = <Text style={{ color: t.ink, fontSize: size.body, lineHeight: 21 }}><Text style={{ color: t.muted }}>{ACTION[e.action] ?? e.action} </Text>{plain(e.title ?? e.id)}</Text>;
          return e.action === "delete" ? <View key={`${e.action}:${e.id}`} style={{ paddingHorizontal: touch.pad, paddingVertical: 6 }}>{words}</View>
            : <PressRow key={`${e.action}:${e.id}`} onPress={() => router.push(entryPath(kindOfId(e.id), e.id) as never)} style={{ marginHorizontal: 0, minHeight: 36, paddingVertical: 6, justifyContent: "center" }}>{words}</PressRow>;
        })}
        <Text style={{ color: t.muted, fontSize: size.small, paddingHorizontal: touch.pad }}>{timeOf(c.at)} · {c.actor.replace(/^agent:/, "")}{c.reason ? ` · ${c.reason}` : ""}{c.reverted ? " · undone" : ""}</Text>
      </View>
      {canUndo && !c.reverted ? (
        <Pressable role="button" onPress={onUndo} disabled={busy} style={({ pressed }) => ({ paddingHorizontal: touch.pad, minHeight: touch.target, justifyContent: "center", opacity: busy || pressed ? 0.4 : 1 })}>
          <Text style={{ color: t.accent, fontSize: 15, fontWeight: "600" }}>Undo</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function Card({ c, canUndo, onUndo, busy }: { c: Change; canUndo: boolean; onUndo: () => void; busy: boolean }) {
  const t = useTheme();
  return (
    <View role="listitem" style={{ borderWidth: 1, borderColor: t.grid, borderRadius: radius, padding: 10, gap: 4, backgroundColor: t.surface, opacity: c.reverted ? 0.6 : 1 }}>
      <Meta>{when(c.at)} · {c.actor.replace(/^agent:/, "")}{c.reason ? ` · ${c.reason}` : ""}</Meta>
      {c.entries.map((e) => (
        <Text key={`${e.action}:${e.id}`} style={{ color: t.ink }}>
          {ACTION[e.action] ?? e.action}{" "}
          {e.action === "delete" ? <Text style={{ color: t.ink2 }}>{plain(e.title ?? e.id)}</Text>
            : <Link href={entryPath(kindOfId(e.id), e.id) as never} style={{ color: t.accent }}>{plain(e.title ?? e.id)}</Link>}
        </Text>
      ))}
      {c.reverted ? <Tag text="Undone" /> : canUndo ? <View style={{ flexDirection: "row" }}><Btn text="Undo" onPress={onUndo} disabled={busy} /></View> : null}
    </View>
  );
}
