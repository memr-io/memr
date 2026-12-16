// One page: where it sits (a trail, and the page tree: a column on wide screens, behind a button on phones), its write-up and working notes, then what is inside it (Inside, or its to-dos as Open, Plan, Done).
import { Link, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { errorText, useNotes, useTodoActions } from "../../core/notes";
import { SHOWN_ROLES, lastLines, localStamps, plain, withoutRoles, type TodoView } from "../../core/shared";
import { AddForm } from "../../ui/AddForm";
import { Btn, Group, Meta, Seg, Tag } from "../../ui/bits";
import { Backlinks } from "../../ui/entry-bits";
import { Markdown } from "../../ui/Markdown";
import { NotesBody } from "../../ui/NotesBody";
import { useWide } from "../../ui/layout";
import { Resizer, useWidth } from "../../ui/Resizer";
import { Screen } from "../../ui/Screen";
import { useSay } from "../../ui/status";
import { useTheme } from "../../ui/theme";
import { PageTree } from "../../ui/Trees";
import { Busy } from "../../ui/Busy";

const VIEWS: [TodoView, string][] = [["tree", "Inside"], ["open", "Open"], ["plan", "Plan"], ["done", "Done"]];

export default function Page() {
  const p = useLocalSearchParams<{ id: string; view?: string; done?: string }>();
  const router = useRouter();
  const t = useTheme();
  const say = useSay();
  const wide = useWide();
  const [treeShown, setTreeShown] = useState(false);
  // the page tree's width: the reader's to change, never more than half the window
  const treeWidth = useWidth("memr.pageTreeWidth", 240, 160, Math.max(160, Math.min(560, useWindowDimensions().width / 2)));
  const todoView = (VIEWS.find(([v]) => v === p.view)?.[0] ?? "tree") as TodoView;
  const treeShowDone = p.done === "1";
  const q = useNotes({ place: "pages", pageId: p.id, todoView, todoWho: "", treeShowDone });
  const act = useTodoActions(say);
  const v = q.data;
  const scope = v?.scope;
  // A renamed page has a new id: the old address still opens it, then shows the new one.
  useEffect(() => { if (scope && scope.id !== p.id) router.replace(`/pages/${encodeURIComponent(scope.id)}` as never); }, [scope, p.id, router]);
  if (v && !scope && !q.isFetching) return <Screen title="Not found"><Meta>This page no longer exists.</Meta><Link href="/pages" style={{ color: t.accent }}>All pages</Link></Screen>;
  const emptyPage = !!scope && todoView === "tree" && !!v?.tree && !withoutRoles(v.tree.children).length;
  const screen = (
    <Screen title={scope ? plain(scope.name) : "…"}>
      <View role="navigation" aria-label="Where this page is" style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
        <Link href="/pages" style={{ color: t.accent, fontSize: 13 }}>Pages</Link>
        {(v?.tree?.ancestors ?? []).map((a) => (
          <Text key={a.id} style={{ color: t.muted, fontSize: 13 }}> › <Link href={`/pages/${encodeURIComponent(a.id)}`} style={{ color: t.accent }}>{plain(a.name)}</Link></Text>
        ))}
      </View>
      {!wide ? <View style={{ alignSelf: "flex-start" }}><Btn text={treeShown ? "Hide page tree" : "Page tree"} onPress={() => setTreeShown((x) => !x)} /></View> : null}
      {!wide && treeShown ? <View style={[styles.treeBox, { borderColor: t.grid, backgroundColor: t.surface }]}><PageTree currentId={scope?.id ?? p.id} /></View> : null}
      {scope ? <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}><Btn text="Edit" onPress={() => router.push(`/entry/${encodeURIComponent(scope.id)}/edit` as never)} /><Tag text={scope.kind} />{((scope.meta as { tags?: string[] }).tags ?? []).map((x) => <Tag key={x} text={x} />)}</View> : null}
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
      {scope ? <AddForm placeholder={`Add a to-do or page to ${plain(scope.name)}…`} kinds={["todo", ...(v?.addKinds ?? [])]}
        onAdd={(e) => act.add({ kind: e.kind, name: e.name, parent_id: scope.id, ...(e.kind === "todo" ? { meta: { status: "open" } } : {}) })} /> : null}
      {scope && !emptyPage ? <Seg label="Show" value={todoView} options={VIEWS} onChange={(view) => router.setParams({ view: view === "tree" ? undefined : view })} /> : null}
      {q.error ? <View style={{ gap: 6 }}><Meta>{errorText(q.error)}</Meta><Btn text="Retry" onPress={() => void q.refetch()} /></View> : null}
      {!v && q.isPending ? <Busy /> : null}
      {v && scope ? <NotesBody v={v} act={act} showDone={treeShowDone} onShowDone={(on) => router.setParams({ done: on ? "1" : undefined })} /> : null}
      {scope ? <Backlinks items={scope.backlinks} /> : null}
    </Screen>
  );
  if (!wide) return screen;
  return (
    <View style={styles.row}>
      <ScrollView style={[styles.side, { width: treeWidth.width, backgroundColor: t.surface }]} contentContainerStyle={styles.sideIn}>
        <PageTree currentId={scope?.id ?? p.id} />
      </ScrollView>
      <Resizer w={treeWidth} label="Page tree width" />
      <View style={styles.main}>{screen}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flex: 1, flexDirection: "row" },
  side: { flexGrow: 0, flexShrink: 0 },
  sideIn: { paddingVertical: 12, paddingHorizontal: 8 },
  main: { flex: 1, minWidth: 0 },
  treeBox: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, padding: 8 },
});
