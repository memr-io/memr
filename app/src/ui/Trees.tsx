// Folding outlines: every page (the Pages outline), the page tree beside one page, and everything inside one page (its Inside view).
import { Link } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { pathTo, plain, withoutRoles, type ProjectNode, type TreeNode } from "../core/shared";
import { useNotes, type useTodoActions } from "../core/notes";
import { Btn, EntryLink, Meta, Tag, WhoTag } from "./bits";
import { Check } from "./Check";
import { size, useTheme } from "./theme";
import { Busy } from "./Busy";

function useFolds() {
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setFolded((f) => { const n = new Set(f); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return { folded, toggle, setFolded };
}

function Fold({ id, name, kids, folded, toggle }: { id: string; name: string; kids: number; folded: boolean; toggle: (id: string) => void }) {
  const t = useTheme();
  if (!kids) return <View style={styles.gap} />;
  return (
    <Pressable role="button" aria-expanded={!folded} aria-label={`${folded ? "Expand" : "Collapse"} ${plain(name)}`} onPress={() => toggle(id)} hitSlop={6} style={styles.gap}>
      <Text style={{ color: t.muted, transform: [{ rotate: folded ? "0deg" : "90deg" }] }}>›</Text>
    </Pressable>
  );
}

const Count = ({ n }: { n: number }) => (n ? <Tag text={String(n)} tone="accent" /> : null);

const allIds = <T extends { id: string; children: T[] }>(ns: T[], out: string[] = []): string[] => {
  for (const n of ns) { if (n.children.length) out.push(n.id); allIds(n.children, out); }
  return out;
};

function FoldAll({ ids, setFolded }: { ids: string[]; setFolded: (s: Set<string>) => void }) {
  if (!ids.length) return null;
  return <View style={styles.line}><Btn text="Collapse all" onPress={() => setFolded(new Set(ids))} /><Btn text="Expand all" onPress={() => setFolded(new Set())} /></View>;
}

export function PageOutline({ nodes }: { nodes: ProjectNode[] }) {
  const t = useTheme();
  const { folded, toggle, setFolded } = useFolds();
  const item = (n: ProjectNode, depth: number) => (
    <View key={n.id} role="listitem">
      <View style={[styles.line, { paddingLeft: depth * 18 }]}>
        <Fold id={n.id} name={n.name} kids={n.children.length} folded={folded.has(n.id)} toggle={toggle} />
        <EntryLink id={n.id} kind={n.kind} row>{plain(n.name)}</EntryLink>
        {n.kind !== "project" ? <Tag text={n.kind} /> : null}
        <Count n={n.open} />
      </View>
      {n.snippet ? <Text numberOfLines={1} style={{ color: t.muted, fontSize: 13, paddingLeft: depth * 18 + 24 }}>{plain(n.snippet)}</Text> : null}
      {n.children.length && !folded.has(n.id) ? n.children.map((c) => item(c, depth + 1)) : null}
    </View>
  );
  return <View style={styles.tree}><FoldAll ids={allIds(nodes)} setFolded={setFolded} /><View role="list">{nodes.map((n) => item(n, 0))}</View></View>;
}

/** The same query as the Pages outline, so the two share what was loaded. */
const OUTLINE = { place: "pages", pageId: null, todoView: "open", todoWho: "", treeShowDone: false } as const;

/**
 * Every page, with the one being read marked: the branch it sits in is open (its parents, its siblings, its own pages), the
 * rest folded. Opening another page opens its branch too, and what the reader opened or folded stays as it was.
 */
export function PageTree({ currentId }: { currentId: string }) {
  const t = useTheme();
  const q = useNotes(OUTLINE);
  const nodes = q.data?.body.type === "pages" ? q.data.body.nodes : [];
  const [open, setOpen] = useState<Set<string>>(new Set());
  const path = pathTo(nodes, currentId).join("\n");
  useEffect(() => {
    if (path) setOpen((o) => { const add = path.split("\n").filter((id) => !o.has(id)); return add.length ? new Set([...o, ...add]) : o; });
  }, [path]);
  const toggle = (id: string) => setOpen((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const item = (n: ProjectNode, depth: number) => {
    const here = n.id === currentId;
    return (
      <View key={n.id} role="listitem">
        <View style={[styles.treeLine, { paddingLeft: depth * 14 }, here && { backgroundColor: t.page, borderLeftColor: t.accent }]}>
          <Fold id={n.id} name={n.name} kids={n.children.length} folded={!open.has(n.id)} toggle={toggle} />
          <Link href={`/pages/${encodeURIComponent(n.id)}`} aria-current={here ? "page" : undefined} numberOfLines={2}
            style={{ flex: 1, color: here ? t.accent : t.ink, fontSize: size.small + 1, fontWeight: here ? "600" : "400" }}>{plain(n.name)}</Link>
        </View>
        {n.children.length && open.has(n.id) ? <View role="list">{n.children.map((c) => item(c, depth + 1))}</View> : null}
      </View>
    );
  };
  return (
    <View role="navigation" aria-label="Page tree" style={styles.pageTree}>
      {q.isPending ? <Busy /> : null}
      {nodes.length ? <View role="list">{nodes.map((n) => item(n, 0))}</View> : null}
    </View>
  );
}

export function InsideTree({ nodes, today, showDone, onShowDone, act }: { nodes: TreeNode[]; today: string; showDone: boolean; onShowDone: (v: boolean) => void; act: ReturnType<typeof useTodoActions> }) {
  const t = useTheme();
  const { folded, toggle, setFolded } = useFolds();
  const children = withoutRoles(nodes);
  const isDone = (n: TreeNode) => n.kind === "todo" && n.status !== "open" && n.status !== "in_progress";
  const openIn = (n: TreeNode): number => n.children.reduce((s, c) => s + openIn(c), n.kind === "todo" && !isDone(n) ? 1 : 0);
  const shows = (n: TreeNode): boolean => showDone || !isDone(n) || n.children.some(shows);
  const finished = (ns: TreeNode[]): number => ns.reduce((s, n) => s + (isDone(n) ? 1 : 0) + finished(n.children), 0);
  const hidden = finished(children);
  const item = (n: TreeNode, depth: number) => {
    const kids = n.children.filter(shows);
    const done = isDone(n);
    const todo = n.kind === "todo";
    const late = !done && !!n.due && n.due < today;
    return (
      <View key={n.id} role="listitem">
        <View style={[styles.line, { paddingLeft: depth * 18 }]}>
          <Fold id={n.id} name={n.name} kids={kids.length} folded={folded.has(n.id)} toggle={toggle} />
          {todo ? <Check checked={done} onChange={(d) => act.setDone(n, d)} label={`Done: ${plain(n.name)}`} disabled={act.pending} /> : null}
          <Text style={done ? { color: t.muted, textDecorationLine: "line-through" } : undefined}><EntryLink id={n.id} kind={n.kind} row>{plain(n.name)}</EntryLink></Text>
          {!todo && n.kind !== "project" ? <Tag text={n.kind} /> : null}
          {n.assignee ? <WhoTag name={n.assignee} /> : null}
          {todo && n.due ? <Tag text={`${late ? "overdue" : "due"} ${n.due}`} tone={late ? "danger" : "muted"} /> : null}
          {todo ? (n.status === "in_progress" ? <Tag text="in progress" tone="accent" /> : null) : <Count n={openIn(n)} />}
        </View>
        {kids.length && !folded.has(n.id) ? kids.map((c) => item(c, depth + 1)) : null}
      </View>
    );
  };
  const shown = children.filter(shows);
  return (
    <View style={styles.tree}>
      <View style={styles.line}>
        {hidden ? <Btn text={`${showDone ? "Hide" : "Show"} ${hidden} finished`} onPress={() => onShowDone(!showDone)} /> : null}
        <FoldAll ids={allIds(shown)} setFolded={setFolded} />
      </View>
      {shown.length ? <View role="list">{shown.map((n) => item(n, 0))}</View> : <Meta>Nothing {hidden ? "open " : ""}inside this page yet. Add a to-do or a page above.</Meta>}
    </View>
  );
}

const styles = StyleSheet.create({
  tree: { gap: 6 },
  line: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, paddingVertical: 3 },
  gap: { width: 18, alignItems: "center" },
  pageTree: { gap: 2 },
  treeLine: { flexDirection: "row", alignItems: "flex-start", gap: 2, paddingVertical: 3, paddingRight: 6, borderLeftWidth: 2, borderLeftColor: "transparent", borderRadius: 4 },
});
