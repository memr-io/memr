// My to-dos: every to-do, wherever it sits. ?view=open|plan|done and ?who= are in the address.
import { useLocalSearchParams, useRouter } from "expo-router";
import { ScrollView, View } from "react-native";
import { errorText, useNotes, useTodoActions } from "../core/notes";
import type { TodoView } from "../core/shared";
import { AddForm } from "../ui/AddForm";
import { Btn, Chip, Meta, Seg } from "../ui/bits";
import { Choice } from "../ui/form";
import { NotesBody } from "../ui/NotesBody";
import { touch, usePhone } from "../ui/phone";
import { Screen } from "../ui/Screen";
import { useSay } from "../ui/status";
import { Busy } from "../ui/Busy";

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
  const show = (view: TodoView) => router.setParams({ view: view === "open" ? undefined : view });
  const failed = q.error ? <View style={{ gap: 6 }}><Meta>{errorText(q.error)}</Meta><Btn text="Retry" onPress={() => void q.refetch()} /></View> : null;
  // The phone app adds from the header (a sheet), and shows whose to-dos as one row of chips to slide along.
  if (usePhone()) {
    return (
      <Screen title="To-dos" actions={[
        { label: "Search", icon: "search", onPress: () => router.push("/search") },
        { label: "Add a to-do", icon: "add", onPress: () => router.push("/add?kinds=todo" as never) },
      ]}>
        <Seg label="Show" value={todoView} options={VIEWS} onChange={show} />
        {v && v.whoChips.length > 2 ? (
          <ScrollView horizontal role="group" aria-label="Assignee" showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -touch.pad, flexGrow: 0 }} contentContainerStyle={{ gap: 8, paddingHorizontal: touch.pad }}>
            {v.whoChips.map(([w, label, n]) => <Chip key={w} text={label} count={n} on={w === todoWho} onPress={() => router.setParams({ who: w || undefined })} />)}
          </ScrollView>
        ) : null}
        {failed}
        {!v && q.isPending ? <Busy /> : null}
        {v ? <NotesBody v={v} act={act} showDone={false} onShowDone={() => {}} /> : null}
      </Screen>
    );
  }
  return (
    <Screen title="To-dos">
      <AddForm placeholder="Add a to-do…" kinds={["todo"]} withWho defaultWho={v?.addWho ?? ""} key={v?.addWho ?? ""}
        onAdd={(e) => act.add({ kind: "todo", name: e.name, meta: { status: "open", ...(e.assignee ? { assignee: e.assignee } : {}) } })} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <Seg label="Show" value={todoView} options={VIEWS} onChange={show} />
        {v && v.whoChips.length > 2 ? (
          <Choice label="Assignee" value={todoWho} options={v.whoChips.map(([w, label, n]) => [w, `${label} (${n})`] as [string, string])}
            onChange={(w) => router.setParams({ who: w || undefined })} />
        ) : null}
      </View>
      {failed}
      {!v && q.isPending ? <Busy /> : null}
      {v ? <NotesBody v={v} act={act} showDone={false} onShowDone={() => {}} /> : null}
    </Screen>
  );
}
