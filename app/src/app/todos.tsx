// My to-dos: every to-do, wherever it sits. ?view=open|plan|done and ?who= are in the address.
import { useLocalSearchParams, useRouter } from "expo-router";
import { View } from "react-native";
import { useNotes, useTodoActions } from "../core/notes";
import type { TodoView } from "../core/shared";
import { AddForm } from "../ui/AddForm";
import { Seg } from "../ui/bits";
import PhoneTodos from "../native/Todos";
import { NotLoaded } from "../ui/NotLoaded";
import { usePhone } from "../ui/phone";
import { Choice } from "../ui/form";
import { NotesBody } from "../ui/NotesBody";
import { Screen } from "../ui/Screen";
import { useSay } from "../ui/status";
import { Busy } from "../ui/Busy";

const VIEWS: [TodoView, string][] = [["open", "Open"], ["plan", "Plan"], ["done", "Done"]];

export default function Todos() { return usePhone() ? <PhoneTodos /> : <PageTodos />; }

function PageTodos() {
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
        {v && v.whoChips.length > 2 ? (
          <Choice label="Assignee" value={todoWho} options={v.whoChips.map(([w, label, n]) => [w, `${label} (${n})`] as [string, string])}
            onChange={(w) => router.setParams({ who: w || undefined })} />
        ) : null}
      </View>
      {q.error ? <NotLoaded error={q.error} onRetry={() => void q.refetch()} over={!!v} /> : null}
      {!v && q.isPending ? <Busy /> : null}
      {v ? <NotesBody v={v} act={act} showDone={false} onShowDone={() => {}} /> : null}
    </Screen>
  );
}
