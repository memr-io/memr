// The outline of every page, nested under its parent, each with its open to-dos counted.
import { View } from "react-native";
import { errorText, useNotes, useTodoActions } from "../../core/notes";
import { AddForm } from "../../ui/AddForm";
import { Btn, Meta } from "../../ui/bits";
import { NotesBody } from "../../ui/NotesBody";
import { Screen } from "../../ui/Screen";
import { useSay } from "../../ui/status";
import { Busy } from "../../ui/Busy";

export default function Pages() {
  const say = useSay();
  const q = useNotes({ place: "pages", pageId: null, todoView: "open", todoWho: "", treeShowDone: false });
  const act = useTodoActions(say);
  const v = q.data;
  return (
    <Screen title="Pages">
      {v ? <AddForm placeholder="New page…" kinds={v.addKinds} onAdd={(e) => act.add({ kind: e.kind, name: e.name })} /> : null}
      {q.error ? <View style={{ gap: 6 }}><Meta>{errorText(q.error)}</Meta><Btn text="Retry" onPress={() => void q.refetch()} /></View> : null}
      {!v && q.isPending ? <Busy /> : null}
      {v ? <NotesBody v={v} act={act} showDone={false} onShowDone={() => {}} /> : null}
    </Screen>
  );
}
