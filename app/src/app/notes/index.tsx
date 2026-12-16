// Every note, as an explorer: the person's own projects and notes as a folding tree, then a folder for each other type (People,
// Places, Orgs, Topics, Goals...). ?type=person (an old chip's address, or /people) opens that folder.
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { View } from "react-native";
import { errorText, useNotes, useTodoActions } from "../../core/notes";
import { PEOPLE_KINDS, canAddKind } from "../../core/people";
import { api } from "../../core/shared";
import { folderKind } from "../../lib/explorer";
import { AddForm } from "../../ui/AddForm";
import { Btn, Meta } from "../../ui/bits";
import { NoteExplorer } from "../../ui/Explorer";
import { Screen } from "../../ui/Screen";
import { useSay } from "../../ui/status";
import { Busy } from "../../ui/Busy";

export default function Notes() {
  const p = useLocalSearchParams<{ type?: string }>();
  const open = folderKind(p.type);
  const say = useSay();
  const q = useNotes({ place: "pages", pageId: null, todoView: "open", todoWho: "", treeShowDone: false });
  const limits = useQuery({ queryKey: ["limits"], queryFn: () => api.limits().catch(() => null), staleTime: 60_000 });
  const act = useTodoActions(say);
  const v = q.data;
  // notes first, then people, places and orgs the plan allows; the folder the address opened is the first choice
  const kinds = v ? [...v.addKinds, ...PEOPLE_KINDS.map((x) => x.kind).filter((k) => canAddKind(limits.data, k))] : [];
  const ordered = open && kinds.includes(open) ? [open, ...kinds.filter((k) => k !== open)] : kinds;
  return (
    <Screen title="Notes">
      {v ? <AddForm key={ordered.join()} placeholder="New note…" kinds={ordered} onAdd={(e) => act.add({ kind: e.kind, name: e.name })} /> : null}
      {q.error ? <View style={{ gap: 6 }}><Meta>{errorText(q.error)}</Meta><Btn text="Retry" onPress={() => void q.refetch()} /></View> : null}
      {!v && q.isPending ? <Busy /> : null}
      {v ? <NoteExplorer openKind={open || undefined} big /> : null}
    </Screen>
  );
}
