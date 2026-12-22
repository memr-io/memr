// One note: where it sits (a trail, and the note tree: a column on wide screens, behind a button on phones), its write-up and working notes, then what is inside it (Inside, or its to-dos as Open, Plan, Done).
import { Link, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { Text, View } from "react-native";
import { errorText, useNotes, useTodoActions } from "../../core/notes";
import { SHOWN_ROLES, lastLines, localStamps, plain, withoutRoles, type TodoView } from "../../core/shared";
import { AddForm } from "../../ui/AddForm";
import { Btn, Group, Meta, Seg, Tag } from "../../ui/bits";
import { addSheet, usePhone } from "../../ui/phone";
import { Backlinks } from "../../ui/entry-bits";
import { Markdown } from "../../ui/Markdown";
import { NotesBody } from "../../ui/NotesBody";
import { WithExplorer } from "../../ui/Explorer";
import { Screen } from "../../ui/Screen";
import { useSay } from "../../ui/status";
import { useTheme } from "../../ui/theme";
import { Busy } from "../../ui/Busy";

const VIEWS: [TodoView, string][] = [["tree", "Inside"], ["open", "Open"], ["plan", "Plan"], ["done", "Done"]];

export default function Page() {
  const p = useLocalSearchParams<{ id: string; view?: string; done?: string }>();
  const router = useRouter();
  const t = useTheme();
  const say = useSay();
  const phone = usePhone();
  const todoView = (VIEWS.find(([v]) => v === p.view)?.[0] ?? "tree") as TodoView;
  const treeShowDone = p.done === "1";
  const q = useNotes({ place: "pages", pageId: p.id, todoView, todoWho: "", treeShowDone });
  const act = useTodoActions(say);
  const v = q.data;
  const scope = v?.scope;
  // A renamed page has a new id: the old address still opens it, then shows the new one.
  useEffect(() => { if (scope && scope.id !== p.id) router.replace(`/notes/${encodeURIComponent(scope.id)}` as never); }, [scope, p.id, router]);
  if (v && !scope && !q.isFetching) return <Screen title="Not found"><Meta>This note no longer exists.</Meta><Link href="/notes" style={{ color: t.accent }}>All notes</Link></Screen>;
  const emptyPage = !!scope && todoView === "tree" && !!v?.tree && !withoutRoles(v.tree.children).length;
  const edit = () => { if (scope) router.push(`/entry/${encodeURIComponent(scope.id)}/edit` as never); };
  const trail = (
      <View role="navigation" aria-label="Where this note is" style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
        <Link href="/notes" style={{ color: t.accent, fontSize: 13 }}>Notes</Link>
        {(v?.tree?.ancestors ?? []).map((a) => (
          <Text key={a.id} style={{ color: t.muted, fontSize: 13 }}> › <Link href={`/notes/${encodeURIComponent(a.id)}`} style={{ color: t.accent }}>{plain(a.name)}</Link></Text>
        ))}
      </View>
  );
  // the phone app adds from the header, its kinds in the sheet
  const add = () => { if (scope) router.push(addSheet(["todo", ...(v?.addKinds ?? [])].join(","), { id: scope.id, name: plain(scope.name) }) as never); };
  return <WithExplorer currentId={scope?.id ?? p.id}>{(toggle) => (
    <Screen title={scope ? plain(scope.name) : phone ? "" : "…"} heading={trail} actions={scope ? [{ label: "Edit", icon: "edit", onPress: edit }, { label: "Add inside", icon: "add", onPress: add }] : []}>
      {phone ? null : trail}
      {scope ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}><Tag text={scope.kind} />{((scope.meta as { tags?: string[] }).tags ?? []).map((x) => <Tag key={x} text={x} />)}</View> : null}
      {phone ? null : (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {scope ? <Btn text="Edit" onPress={edit} /> : null}
          {toggle}
        </View>
      )}
      {scope?.detail ? <Markdown text={scope.detail} mentions={scope.mentions} /> : null}
      {v ? SHOWN_ROLES.map(([role, label]) => {
        const node = v.roleNodes[role];
        if (!node) return null;
        const text = v.roleText.get(node.id)?.detail ?? "";
        const shown = role === "log" || role === "decisions" ? lastLines(localStamps(text), 5) : { text, cut: false };
        return (
          <View key={role} style={{ gap: 2 }}>
            <Group title={label} />
            {shown.cut ? <Meta>…</Meta> : null}
            {shown.text ? <Markdown text={shown.text} mentions={v.roleText.get(node.id)?.mentions} compact /> : <Meta>Empty.</Meta>}
            <Link href={`/entry/${encodeURIComponent(node.id)}`} style={{ color: t.accent, fontSize: 13 }}>Open {label.toLowerCase()}</Link>
          </View>
        );
      }) : null}
      {scope && !phone ? <AddForm placeholder={`Add a to-do or note to ${plain(scope.name)}…`} kinds={["todo", ...(v?.addKinds ?? [])]}
        onAdd={(e) => act.add({ kind: e.kind, name: e.name, parent_id: scope.id, ...(e.kind === "todo" ? { meta: { status: "open" } } : {}) })} /> : null}
      {scope && !emptyPage ? <Seg label="Show" value={todoView} options={VIEWS} onChange={(view) => router.setParams({ view: view === "tree" ? undefined : view })} /> : null}
      {q.error ? <View style={{ gap: 6 }}><Meta>{errorText(q.error)}</Meta><Btn text="Retry" onPress={() => void q.refetch()} /></View> : null}
      {!v && q.isPending ? <Busy /> : null}
      {v && scope ? <NotesBody v={v} act={act} showDone={treeShowDone} onShowDone={(on) => router.setParams({ done: on ? "1" : undefined })} /> : null}
      {scope ? <Backlinks items={scope.backlinks} /> : null}
    </Screen>
  )}</WithExplorer>;
}
