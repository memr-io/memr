// People, places or orgs (one kind), by name, with a way to add one: the Notes view's People, Places and Orgs chips.
import { useQuery } from "@tanstack/react-query";
import { View } from "react-native";
import { useEntities } from "../core/editing";
import { errorText, useTodoActions } from "../core/notes";
import { PEOPLE_KINDS, canAddKind, peopleOf, type PeopleKind } from "../core/people";
import { api, plain } from "../core/shared";
import { AddForm } from "./AddForm";
import { Btn, EntryLink, Meta, Tag } from "./bits";
import { useSay } from "./status";
import { Busy } from "./Busy";

export function PeopleList({ kind }: { kind: PeopleKind }) {
  const say = useSay();
  const act = useTodoActions(say);
  const about = PEOPLE_KINDS.find((x) => x.kind === kind)!;
  const q = useEntities();
  const limits = useQuery({ queryKey: ["limits"], queryFn: () => api.limits().catch(() => null), staleTime: 60_000 });
  const rows = peopleOf(q.data ?? [], kind);
  return (
    <View style={{ gap: 12 }}>
      {canAddKind(limits.data, kind) ? (
        <AddForm key={kind} placeholder={`Add a ${about.one}…`} kinds={[kind]} onAdd={(e) => act.add({ kind, name: e.name })} />
      ) : null}
      {q.error ? <View style={{ gap: 6 }}><Meta>{errorText(q.error)}</Meta><Btn text="Retry" onPress={() => void q.refetch()} /></View> : null}
      {q.isPending ? <Busy /> : null}
      {q.data && !rows.length ? <Meta>No {about.label.toLowerCase()} yet.</Meta> : null}
      <View role="list" aria-label={about.label} style={{ gap: 6 }}>
        {rows.map((e) => (
          <View key={e.id} role="listitem" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <EntryLink id={e.id} kind={e.kind} row>{plain(e.name)}</EntryLink>
            {e.subkind ? <Tag text={e.subkind} tone="muted" /> : null}
            {e.sensitive ? <Tag text="sensitive" tone="muted" /> : null}
          </View>
        ))}
      </View>
    </View>
  );
}
