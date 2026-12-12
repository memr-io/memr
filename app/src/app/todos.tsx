// My to-dos: every to-do, wherever it sits. ?view=open|plan|done and ?who= are in the address, as in ui/.
import { useLocalSearchParams, useRouter } from "expo-router";
import { View } from "react-native";
import { errorText, useNotes, useTodoActions } from "../core/notes";
import type { TodoView } from "../core/shared";
import { AddForm } from "../ui/AddForm";
import { Btn, Chip, Meta, Seg } from "../ui/bits";
import { NotesBody } from "../ui/NotesBody";
import { Screen } from "../ui/Screen";
import { useSay } from "../ui/status";

const VIEWS: [TodoView, string][] = [["open", "Open"], ["plan", "Plan"], ["done", "Done"]];

export default function Todos() {
  const p = useLocalSearchParams<{ view?: string; who?: string }>();
  const router = useRouter();
  const say = useSay();
  const todoView = (VIEWS.find(([v]) => v === p.view)?.[0] ?? "open") as TodoView;
  const todoWho = p.who ?? "";
  const q = useNotes({ place: "todos", pageId: null, todoView, todoWho, treeShowDone: false });
  const act = useTodoActions(say);
  const v = q.data;
  return (
    <Screen title="To-dos">
      <AddForm placeholder="Add a to-do…" kinds={["todo"]} withWho defaultWho={v?.addWho ?? ""} key={v?.addWho ?? ""}
        onAdd={(e) => act.add({ kind: "todo", name: e.name, meta: { status: "open", ...(e.assignee ? { assignee: e.assignee } : {}) } })} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <Seg label="Show" value={todoView} options={VIEWS} onChange={(view) => router.setParams({ view: view === "open" ? undefined : view })} />
        {v && v.whoChips.length > 2 ? v.whoChips.map(([w, label, n]) => (
          <Chip key={w || "all"} text={label} count={n} on={w === todoWho} onPress={() => router.setParams({ who: w || undefined })} />
        )) : null}
      </View>
      {q.error ? <View style={{ gap: 6 }}><Meta>{errorText(q.error)}</Meta><Btn text="Retry" onPress={() => void q.refetch()} /></View> : null}
      {!v && q.isPending ? <Meta>Loading…</Meta> : null}
      {v ? <NotesBody v={v} act={act} showDone={false} onShowDone={() => {}} /> : null}
    </Screen>
  );
}
