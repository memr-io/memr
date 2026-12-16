// Every note: the outline (each nested under its parent, with its open to-dos counted), or one type of note (?type=): projects,
// topics, goals and plain notes as a list, people, places and orgs as their own list.
import { useLocalSearchParams, useRouter } from "expo-router";
import { View } from "react-native";
import { errorText, useNotes, useTodoActions } from "../../core/notes";
import { NOTE_TYPES, noteType, notesOfType } from "../../core/shared";
import { AddForm } from "../../ui/AddForm";
import { Btn, Chip, Meta } from "../../ui/bits";
import { NotesBody } from "../../ui/NotesBody";
import { PeopleList } from "../../ui/PeopleList";
import { Screen } from "../../ui/Screen";
import { useSay } from "../../ui/status";
import { PageOutline } from "../../ui/Trees";
import { Busy } from "../../ui/Busy";

export default function Notes() {
  const p = useLocalSearchParams<{ type?: string }>();
  const router = useRouter();
  const type = noteType(p.type);
  const say = useSay();
  const q = useNotes({ place: "pages", pageId: null, todoView: "open", todoWho: "", treeShowDone: false });
  const act = useTodoActions(say);
  const v = q.data;
  const people = type === "person" || type === "place" || type === "org";
  const listed = v && type && !people && v.body.type === "pages" ? notesOfType(v.body.nodes, type) : null;
  return (
    <Screen title="Notes">
      <View role="group" aria-label="Type" style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
        {NOTE_TYPES.map(([k, label]) => <Chip key={k || "all"} text={label} on={type === k} onPress={() => router.setParams({ type: k || undefined })} />)}
      </View>
      {people ? <PeopleList kind={type} /> : (
        <>
          {v ? <AddForm key={type} placeholder={`New ${type && type !== "note" ? type : "note"}…`} kinds={type ? [type] : v.addKinds}
            onAdd={(e) => act.add({ kind: e.kind, name: e.name })} /> : null}
          {q.error ? <View style={{ gap: 6 }}><Meta>{errorText(q.error)}</Meta><Btn text="Retry" onPress={() => void q.refetch()} /></View> : null}
          {!v && q.isPending ? <Busy /> : null}
          {listed ? (listed.length ? <PageOutline nodes={listed} /> : <Meta>None yet.</Meta>)
            : v ? <NotesBody v={v} act={act} showDone={false} onShowDone={() => {}} /> : null}
        </>
      )}
    </Screen>
  );
}
