// People, places and orgs: one kind at a time (?kind=person|place|org), by name, with a way to add one. Each opens as an entry
// (its events, its write-up).
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { View } from "react-native";
import { useEntities } from "../core/editing";
import { errorText, useTodoActions } from "../core/notes";
import { PEOPLE_KINDS, canAddKind, peopleCounts, peopleKind, peopleOf } from "../core/people";
import { api, plain } from "../core/shared";
import { AddForm } from "../ui/AddForm";
import { Btn, EntryLink, Meta, Seg, Tag } from "../ui/bits";
import { Screen } from "../ui/Screen";
import { useSay } from "../ui/status";
import { Busy } from "../ui/Busy";

export default function People() {
  const p = useLocalSearchParams<{ kind?: string }>();
  const router = useRouter();
  const say = useSay();
  const act = useTodoActions(say);
  const kind = peopleKind(p.kind);
  const about = PEOPLE_KINDS.find((x) => x.kind === kind)!;
  const q = useEntities();
  const limits = useQuery({ queryKey: ["limits"], queryFn: () => api.limits().catch(() => null), staleTime: 60_000 });
  const all = q.data ?? [];
  const counts = peopleCounts(all);
  const rows = peopleOf(all, kind);
  return (
    <Screen title="People">
      {canAddKind(limits.data, kind) ? (
        <AddForm key={kind} placeholder={`Add a ${about.one}…`} kinds={[kind]} onAdd={(e) => act.add({ kind, name: e.name })} />
      ) : null}
      <Seg label="Show" value={kind} options={PEOPLE_KINDS.map((x) => [x.kind, q.data ? `${x.label} (${counts[x.kind]})` : x.label])}
        onChange={(k) => router.setParams({ kind: k === "person" ? undefined : k })} />
      {q.error ? <View style={{ gap: 6 }}><Meta>{errorText(q.error)}</Meta><Btn text="Retry" onPress={() => void q.refetch()} /></View> : null}
      {q.isPending ? <Busy /> : null}
      {q.data && !rows.length ? <Meta>No {about.label.toLowerCase()} yet.</Meta> : null}
      <View role="list" style={{ gap: 6 }}>
        {rows.map((e) => (
          <View key={e.id} role="listitem" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <EntryLink id={e.id} kind={e.kind} row>{plain(e.name)}</EntryLink>
            {e.subkind ? <Tag text={e.subkind} tone="muted" /> : null}
            {e.sensitive ? <Tag text="sensitive" tone="muted" /> : null}
          </View>
        ))}
      </View>
    </Screen>
  );
}
