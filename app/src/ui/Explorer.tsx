// The note explorer: the person's own projects and notes as a folding tree, then a folder for each other type (People, Places,
// Orgs, Topics, Goals...) with a count. The Notes tab is one; every note's page (a person's too) has one beside it, with that
// entry marked and its branch or folder open. Arrow keys move through it on the web; a long folder shows its entries a page at a time.
import { Link } from "expo-router";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useEntities } from "../core/editing";
import { entryPath } from "../core/markdown";
import { useNotes } from "../core/notes";
import { plain, type ProjectNode } from "../core/shared";
import { FOLDER_PAGE, explorerFolders, explorerTop, openFor, type Folder } from "../lib/explorer";
import { Btn, Meta, Tag } from "./bits";
import { Busy } from "./Busy";
import { useWide } from "./layout";
import { Resizer, useWidth } from "./Resizer";
import { size, useTheme } from "./theme";

/** The same query as the notes outline, so the two share what was loaded. */
const OUTLINE = { place: "pages", pageId: null, todoView: "open", todoWho: "", treeShowDone: false } as const;

type Key = { key: string; preventDefault(): void; target?: unknown; currentTarget?: unknown; nativeEvent?: { target?: unknown } };
const ITEMS = "a[href], [data-folder]";

/** Up and down move between entries, right opens and left closes the one with focus, Home and End go to the ends. */
function onTreeKey(e: Key) {
  const root = e.currentTarget as HTMLElement | null;
  if (!root || !["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) return;
  const items = [...root.querySelectorAll<HTMLElement>(ITEMS)];
  const at = (e.nativeEvent?.target ?? e.target) as HTMLElement | null;
  const i = at ? items.indexOf(at) : -1;
  if (i < 0) return;
  e.preventDefault();
  if (e.key === "ArrowDown") items[Math.min(i + 1, items.length - 1)].focus();
  else if (e.key === "ArrowUp") items[Math.max(i - 1, 0)].focus();
  else if (e.key === "Home") items[0].focus();
  else if (e.key === "End") items[items.length - 1].focus();
  else {
    const want = e.key === "ArrowRight" ? "false" : "true";
    const fold = at!.matches("[data-folder]") ? at! : at!.parentElement?.querySelector<HTMLElement>("[aria-expanded]");
    if (fold?.getAttribute("aria-expanded") === want) fold.click();
  }
}

export function NoteExplorer({ currentId, openKind, big }: { currentId?: string; openKind?: string; big?: boolean }) {
  const t = useTheme();
  const q = useNotes(OUTLINE);
  const ents = useEntities();
  const nodes = q.data?.body.type === "pages" ? q.data.body.nodes : null;
  const top = useMemo(() => explorerTop(nodes ?? []), [nodes]);
  const folders = useMemo(() => explorerFolders(nodes ?? [], ents.data ?? []), [nodes, ents.data]);
  const [open, setOpen] = useState<Set<string>>(() => new Set(openKind ? [`folder:${openKind}`] : []));
  const [shown, setShown] = useState<Record<string, number>>({});
  const want = [...openFor(top, folders, currentId), ...(openKind ? [`folder:${openKind}`] : [])].join("\n");
  // Opening another entry opens its branch or folder too; what the reader opened or folded stays as it was.
  useEffect(() => {
    if (want) setOpen((o) => { const add = want.split("\n").filter((id) => !o.has(id)); return add.length ? new Set([...o, ...add]) : o; });
  }, [want]);
  const toggle = (id: string) => setOpen((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const font = big ? size.body : size.small + 1;
  const row = (here: boolean, depth: number) => [styles.line, { paddingLeft: depth * 14 }, here && { backgroundColor: t.page, borderLeftColor: t.accent }];
  const link = (id: string, kind: string, name: string, here: boolean, extra?: ReactNode) => (
    <>
      <Link href={entryPath(kind, id) as never} aria-current={here ? "page" : undefined} numberOfLines={2}
        style={{ flex: 1, color: here ? t.accent : t.ink, fontSize: font, fontWeight: here ? "600" : "400" }}>{plain(name)}</Link>
      {extra}
    </>
  );
  const note = (n: ProjectNode, depth: number): ReactNode => {
    const here = n.id === currentId;
    const isOpen = open.has(n.id);
    return (
      <View key={n.id} role="listitem">
        <View style={row(here, depth)}>
          {n.children.length ? (
            <Pressable role="button" aria-expanded={isOpen} aria-label={`${isOpen ? "Collapse" : "Expand"} ${plain(n.name)}`} onPress={() => toggle(n.id)} hitSlop={6} style={styles.fold}>
              <Text style={{ color: t.muted, transform: [{ rotate: isOpen ? "90deg" : "0deg" }] }}>›</Text>
            </Pressable>
          ) : <View style={styles.fold} />}
          {link(n.id, n.kind, n.name, here, big && n.open ? <Tag text={String(n.open)} tone="accent" /> : null)}
        </View>
        {n.children.length && isOpen ? <View role="list">{n.children.map((c) => note(c, depth + 1))}</View> : null}
      </View>
    );
  };
  const folder = (f: Folder) => {
    const isOpen = open.has(f.id);
    const limit = shown[f.id] ?? FOLDER_PAGE;
    return (
      <View key={f.id} role="listitem">
        <Pressable role="button" aria-expanded={isOpen} aria-label={`${f.label}, ${f.entries.length}`} onPress={() => toggle(f.id)}
          {...({ dataSet: { folder: f.kind } } as object)} style={[styles.line, styles.folder]}>
          <View style={styles.fold}><Text style={{ color: t.muted, transform: [{ rotate: isOpen ? "90deg" : "0deg" }] }}>›</Text></View>
          <Text style={{ flex: 1, color: t.ink, fontSize: font, fontWeight: "600" }}>{f.label}</Text>
          <Tag text={String(f.entries.length)} tone="muted" />
        </Pressable>
        {/* a folder's entries are made only once it is opened, and a page at a time */}
        {isOpen ? (
          <View role="list" aria-label={f.label}>
            {f.entries.slice(0, limit).map((e) => (
              <View key={e.id} role="listitem" style={row(e.id === currentId, 1)}>
                <View style={styles.fold} />
                {link(e.id, e.kind, e.name, e.id === currentId)}
              </View>
            ))}
            {f.entries.length > limit ? (
              <View style={{ paddingLeft: 32, paddingVertical: 4, alignSelf: "flex-start" }}>
                <Btn text={`Show ${Math.min(FOLDER_PAGE, f.entries.length - limit)} more`} onPress={() => setShown((s) => ({ ...s, [f.id]: limit + FOLDER_PAGE }))} />
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  };
  return (
    <View role="navigation" aria-label="Note tree" style={styles.tree}
      {...(Platform.OS === "web" ? { onKeyDown: onTreeKey as never } : {})}>
      {!nodes && q.isPending ? <Busy /> : null}
      {nodes && ents.data && !top.length && !folders.length ? <Meta>No notes yet.</Meta> : null}
      <View role="list">
        {top.map((n) => note(n, 0))}
        {folders.map(folder)}
      </View>
    </View>
  );
}

/**
 * An entry's page with the explorer beside it: a resizable column on wide screens; on a phone, behind a button that
 * `children` is given to place (null on wide screens).
 */
export function WithExplorer({ currentId, children }: { currentId?: string; children: (toggle: ReactNode) => ReactNode }) {
  const t = useTheme();
  const wide = useWide();
  const [shown, setShown] = useState(false);
  // the tree's width: the reader's to change, never more than half the window
  const w = useWidth("memr.pageTreeWidth", 240, 160, Math.max(160, Math.min(560, useWindowDimensions().width / 2)));
  if (!wide) {
    return children(
      <>
        <View style={{ alignSelf: "flex-start" }}><Btn text={shown ? "Hide note tree" : "Note tree"} onPress={() => setShown((x) => !x)} /></View>
        {shown ? <View style={[styles.box, { borderColor: t.grid, backgroundColor: t.surface }]}><NoteExplorer currentId={currentId} /></View> : null}
      </>,
    );
  }
  return (
    <View style={styles.row}>
      <ScrollView style={[styles.side, { width: w.width, backgroundColor: t.surface }]} contentContainerStyle={styles.sideIn}>
        <NoteExplorer currentId={currentId} />
      </ScrollView>
      <Resizer w={w} label="Note tree width" />
      <View style={styles.main}>{children(null)}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  tree: { gap: 2 },
  line: { flexDirection: "row", alignItems: "flex-start", gap: 2, paddingVertical: 3, paddingRight: 6, borderLeftWidth: 2, borderLeftColor: "transparent", borderRadius: 4 },
  folder: { alignItems: "center", marginTop: 4 },
  fold: { width: 18, alignItems: "center" },
  row: { flex: 1, flexDirection: "row" },
  side: { flexGrow: 0, flexShrink: 0 },
  sideIn: { paddingVertical: 12, paddingHorizontal: 8 },
  main: { flex: 1, minWidth: 0 },
  box: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, padding: 8 },
});
