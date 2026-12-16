// The Notes tab's first page. On wide screens the explorer is beside it (NotesFrame, app/notes/_layout.tsx) with the New note
// button, so this only says where to start; on a phone the explorer fills it, under the button. ?type=person (an old chip's
// address, or /people) opens that folder.
import { useLocalSearchParams } from "expo-router";
import { View } from "react-native";
import { errorText, useNotes } from "../../core/notes";
import { folderKind } from "../../lib/explorer";
import { Btn, Meta } from "../../ui/bits";
import { NoteExplorer, notesPath } from "../../ui/Explorer";
import { useWide } from "../../ui/layout";
import { NewNote } from "../../ui/NewNote";
import { Screen } from "../../ui/Screen";
import { Busy } from "../../ui/Busy";

export default function Notes() {
  const p = useLocalSearchParams<{ type?: string }>();
  const open = folderKind(p.type);
  const wide = useWide();
  const q = useNotes({ place: "pages", pageId: null, todoView: "open", todoWho: "", treeShowDone: false });
  const v = q.data;
  return (
    <Screen title="Notes">
      {wide ? null : <NewNote first={open || undefined} open={notesPath} />}
      {q.error ? <View style={{ gap: 6 }}><Meta>{errorText(q.error)}</Meta><Btn text="Retry" onPress={() => void q.refetch()} /></View> : null}
      {!v && q.isPending ? <Busy /> : null}
      {v && wide ? <Meta>Open a note from the tree, or make a new one.</Meta> : null}
      {v && !wide ? <NoteExplorer openKind={open || undefined} big /> : null}
    </Screen>
  );
}
