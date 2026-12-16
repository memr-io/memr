// Recent changes: every write, newest first; each can be undone (where the host offers it).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "expo-router";
import { Text, View } from "react-native";
import { ACTION, kindOfId } from "../core/feed";
import { entryPath } from "../core/markdown";
import { errorText } from "../core/notes";
import { api, caps, plain, type Change } from "../core/shared";
import { Btn, Meta, Tag } from "../ui/bits";
import { Screen } from "../ui/Screen";
import { useSay } from "../ui/status";
import { radius, useTheme } from "../ui/theme";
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
  return (
    <Screen title="Recent changes">
      <Meta>{canUndo ? "Every change applies at once, and any change can be undone. If something was edited again since, undo that later change first." : "Every change, newest first."}</Meta>
      {q.error ? <View style={{ gap: 6 }}><Meta>{errorText(q.error)}</Meta><Btn text="Retry" onPress={() => void q.refetch()} /></View> : null}
      {q.isPending ? <Busy /> : null}
      {q.data && !q.data.length ? <Meta>Nothing yet.</Meta> : null}
      <View role="list" style={{ gap: 8 }}>
        {(q.data ?? []).map((c) => <Card key={c.change} c={c} canUndo={canUndo} onUndo={() => undo.mutate(c.change)} busy={undo.isPending} />)}
      </View>
    </Screen>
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
