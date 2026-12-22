// The note explorer: the person's own projects and notes as a folding tree, then a folder for each other type (People, Places,
// Orgs, Topics, Goals...) with a count. On wide screens the Notes tab keeps one beside whatever it shows (NotesFrame, in
// app/notes/_layout.tsx), so opening an entry from it changes only the page; an entry opened outside the tab has its own beside
// it, with that entry marked and its branch or folder open. Arrow keys move through it on the web; a long folder shows its entries a page at a time.
import { Link, useGlobalSearchParams, usePathname, useRouter } from "expo-router";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useEntities } from "../core/editing";
import { entryPath } from "../core/markdown";
import { useNotes } from "../core/notes";
import { plain, type ProjectNode } from "../core/shared";
import { FOLDER_PAGE, explorerFolders, explorerTop, folderKind, openFor, type Folder } from "../lib/explorer";
import { Btn, Meta, PressRow, Tag } from "./bits";
import { Busy } from "./Busy";
import { NewNote } from "./NewNote";
import { Chevron } from "./icons";
import { useWide } from "./layout";
import { Resizer, useWidth } from "./Resizer";
import { touch, usePhone } from "./phone";
import { size, useTheme } from "./theme";
import { PhoneFold } from "./Trees";

/** The same query as the notes outline, so the two share what was loaded. */
const OUTLINE = { place: "pages", pageId: null, todoView: "open", todoWho: "", treeShowDone: false } as const;

/** True inside the Notes tab on a wide screen, where NotesFrame already shows the explorer: a page there adds none of its own. */
const Framed = createContext(false);
/** True anywhere inside the Notes tab: its explorer's entries open inside the tab (a person at /notes/entry/<id>), so the tab stays. */
const InNotes = createContext(false);

/** Where an entry opens from the Notes tab: pages and events as anywhere, any other entry inside the tab. */
export const notesPath = (kind: string, id: string): string => {
  const p = entryPath(kind, id);
  return p.startsWith("/entry/") ? `/notes${p}` : p;
};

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
  const phone = usePhone();
  const router = useRouter();
  const inNotes = useContext(InNotes);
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
      <Link href={(inNotes ? notesPath : entryPath)(kind, id) as never} aria-current={here ? "page" : undefined} numberOfLines={2}
        style={{ flex: 1, color: here ? t.accent : t.ink, fontSize: font, fontWeight: here ? "600" : "400" }}>{plain(name)}</Link>
      {extra}
    </>
  );
  // the phone app's: the whole row opens the entry, its fold is at the row's end
  const phoneRow = (id: string, kind: string, name: string, depth: number, extra?: ReactNode) => (
    <PressRow onPress={() => router.push(entryPath(kind, id) as never)} style={[styles.phoneLine, { paddingLeft: touch.pad + depth * 20 }]}>
      <Text numberOfLines={2} style={{ flex: 1, color: t.ink, fontSize: size.body }}>{plain(name)}</Text>
      {extra}
    </PressRow>
  );
  const note = (n: ProjectNode, depth: number): ReactNode => {
    const here = n.id === currentId;
    const isOpen = open.has(n.id);
    if (phone) {
      return (
        <View key={n.id} role="listitem">
          <View style={[styles.phoneRow, { borderBottomColor: t.grid }]}>
            {phoneRow(n.id, n.kind, n.name, depth, n.open ? <Text aria-label={`${n.open} open to-dos`} style={{ color: t.accent, fontSize: 15, fontWeight: "600" }}>{n.open}</Text> : null)}
            {n.children.length ? <PhoneFold id={n.id} name={n.name} folded={!isOpen} toggle={toggle} /> : <View style={{ width: 32 }} />}
          </View>
          {n.children.length && isOpen ? <View role="list">{n.children.map((c) => note(c, depth + 1))}</View> : null}
        </View>
      );
    }
    return (
      <View key={n.id} role="listitem">
        <View style={row(here, depth)}>
          {n.children.length ? (
            <Pressable role="button" aria-expanded={isOpen} aria-label={`${isOpen ? "Collapse" : "Expand"} ${plain(n.name)}`} onPress={() => toggle(n.id)} hitSlop={6} style={styles.fold}>
              <Text style={{ color: t.muted, transform: [{ rotate: isOpen ? "90deg" : "0deg" }] }}>›</Text>
            </Pressable>
          ) : <View style={styles.fold} />}
          {link(n.id, n.kind, n.name, here, n.open ? <Tag text={String(n.open)} tone="accent" /> : null)}
        </View>
        {n.children.length && isOpen ? <View role="list">{n.children.map((c) => note(c, depth + 1))}</View> : null}
      </View>
    );
  };
  const folder = (f: Folder) => {
    const isOpen = open.has(f.id);
    const limit = shown[f.id] ?? FOLDER_PAGE;
    if (phone) {
      return (
        <View key={f.id} role="listitem">
          <Pressable role="button" aria-expanded={isOpen} aria-label={`${f.label}, ${f.entries.length}`} onPress={() => toggle(f.id)}
            style={({ pressed }) => [styles.phoneRow, styles.phoneFolder, { borderBottomColor: t.grid, backgroundColor: pressed ? t.pageAlt : "transparent" }]}>
            <Text style={{ flex: 1, color: t.ink, fontSize: size.body, fontWeight: "600" }}>{f.label}</Text>
            <Text style={{ color: t.muted, fontSize: 15 }}>{f.entries.length}</Text>
            <View style={{ width: 48, alignItems: "center", transform: [{ rotate: isOpen ? "90deg" : "0deg" }] }}><Chevron size={20} color={t.muted} /></View>
          </Pressable>
          {isOpen ? (
            <View role="list" aria-label={f.label}>
              {f.entries.slice(0, limit).map((e) => <View key={e.id} role="listitem" style={[styles.phoneRow, { borderBottomColor: t.grid }]}>{phoneRow(e.id, e.kind, e.name, 1)}</View>)}
              {f.entries.length > limit ? <View style={{ paddingVertical: 10, paddingLeft: 20, alignSelf: "flex-start" }}><Btn text={`Show ${Math.min(FOLDER_PAGE, f.entries.length - limit)} more`} onPress={() => setShown((s) => ({ ...s, [f.id]: limit + FOLDER_PAGE }))} /></View> : null}
            </View>
          ) : null}
        </View>
      );
    }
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
 * The Notes tab's frame (app/notes/_layout.tsx): on wide screens a resizable column with the New note button and the explorer,
 * which stays as it is while the page beside it changes; on a phone just the page (it shows the explorer itself).
 */
export function NotesFrame({ children }: { children: ReactNode }) {
  const t = useTheme();
  const wide = useWide();
  const path = usePathname();
  const p = useGlobalSearchParams<{ id?: string; type?: string }>();
  const here = path === "/notes" || path.startsWith("/notes/");
  const currentId = here && typeof p.id === "string" ? p.id : undefined;
  const openKind = here ? folderKind(typeof p.type === "string" ? p.type : undefined) || undefined : undefined;
  const w = useTreeWidth();
  if (!wide) return <InNotes.Provider value>{children}</InNotes.Provider>;
  return (
    <InNotes.Provider value>
      <Framed.Provider value>
        <View style={styles.row}>
          <ScrollView style={[styles.side, { width: w.width, backgroundColor: t.surface }]} contentContainerStyle={[styles.sideIn, { gap: 10 }]}>
            <NewNote first={openKind} open={notesPath} />
            <NoteExplorer currentId={currentId} openKind={openKind} />
          </ScrollView>
          <Resizer w={w} label="Note tree width" />
          <View style={styles.main}>{children}</View>
        </View>
      </Framed.Provider>
    </InNotes.Provider>
  );
}

/** The tree's width: the reader's to change, never more than half the window. */
const useTreeWidth = () => useWidth("memr.pageTreeWidth", 240, 160, Math.max(160, Math.min(560, useWindowDimensions().width / 2)));

/**
 * An entry's page with the explorer beside it: a resizable column on wide screens (none in the Notes tab, whose frame has
 * it already); on a phone, behind a button that `children` is given to place (null on wide screens).
 */
export function WithExplorer({ currentId, children }: { currentId?: string; children: (toggle: ReactNode) => ReactNode }) {
  const t = useTheme();
  const wide = useWide();
  const framed = useContext(Framed);
  const [shown, setShown] = useState(false);
  const w = useTreeWidth();
  // the phone app has the tree on the Notes tab, one Back away
  if (usePhone()) return children(null);
  if (!wide) {
    return children(
      <>
        <View style={{ alignSelf: "flex-start" }}><Btn text={shown ? "Hide note tree" : "Note tree"} onPress={() => setShown((x) => !x)} /></View>
        {shown ? <View style={[styles.box, { width: "100%", borderColor: t.grid, backgroundColor: t.surface }]}><NoteExplorer currentId={currentId} /></View> : null}
      </>,
    );
  }
  if (framed) return children(null);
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
  phoneRow: { flexDirection: "row", alignItems: "stretch", marginHorizontal: -touch.pad, borderBottomWidth: StyleSheet.hairlineWidth },
  phoneLine: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10, marginHorizontal: 0, minHeight: 48 },
  phoneFolder: { alignItems: "center", paddingLeft: touch.pad, minHeight: 50 },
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
