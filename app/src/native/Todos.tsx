// The phone app's to-dos. The three lists (open, the plan, done) stay as they are once drawn, one of them on show, so changing between
// them is only a matter of which one shows, and each keeps its place. Rows draw as they scroll into view. Whose to-dos show is worked
// out here from what is loaded, not asked for again.
import { useLocalSearchParams, useRouter, useScrollToTop } from "expo-router";
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ComponentRef, type RefObject } from "react";
import { ScrollView, SectionList, Text, View } from "react-native";
import { errorText, useNotes, useNotesAhead, useTodoActions } from "../core/notes";
import type { NoteRow, NotesView, TodoView } from "../core/shared";
import { Btn, Chip, Group, Meta, Seg } from "../ui/bits";
import { Busy } from "../ui/Busy";
import { haptic } from "../ui/haptics";
import { KeptViews } from "../ui/KeptViews";
import { addSheet, touch } from "../ui/phone";
import { PhoneHeader, useRefresh } from "../ui/PhoneScreen.native";
import { useSay } from "../ui/status";
import { useTheme } from "../ui/theme";
import { PhoneTodoRow } from "../ui/TodoRow";

type Tab = Extract<TodoView, "open" | "plan" | "done">;
const VIEWS: [Tab, string][] = [["open", "Open"], ["plan", "Plan"], ["done", "Done"]];
const asView = (v: unknown): Tab => VIEWS.find(([x]) => x === v)?.[0] ?? "open";
type Actions = ReturnType<typeof useTodoActions>;
type Lists = Partial<Record<Tab, ComponentRef<typeof SectionList> | null>>;
type Section = { key: string; title?: string; hint?: string; count?: number; about?: string; data: NoteRow[] };

export default function Todos() {
  const router = useRouter();
  const p = useLocalSearchParams<{ view?: string; who?: string }>();
  const [view, setView] = useState<Tab>(asView(p.view));
  const [who, setWho] = useState((p.who ?? "").toLowerCase());
  // an address that names a list or a person (a link into the app) picks it
  useEffect(() => { if (p.view) setView(asView(p.view)); if (p.who) setWho(p.who.toLowerCase()); }, [p.view, p.who]);
  // the lists drawn so far; the others follow, out of sight, once the first has settled
  const [drawn, setDrawn] = useState<Tab[]>([view]);
  useEffect(() => { const id = setTimeout(() => setDrawn(VIEWS.map(([v]) => v)), 1200); return () => clearTimeout(id); }, []);
  useNotesAhead({ place: "todos", pageId: null, todoView: "done", todoWho: "", treeShowDone: false }, true);

  // one set of actions for every row, always the latest
  const latest = useTodoActions(useSay());
  const now = useRef(latest);
  now.current = latest;
  const act = useMemo(() => new Proxy({} as Actions, { get: (_, k) => now.current[k as keyof Actions] }), []);
  // the lists out of sight take a new person a moment later, out of the way of the one on show
  const [settledWho, setSettledWho] = useState(who);
  useEffect(() => { const id = setTimeout(() => setSettledWho(who), 600); return () => clearTimeout(id); }, [who]);
  // a tap on the tab goes to the top of the list on show
  const lists = useRef<Lists>({});
  const shown = useRef(view);
  shown.current = view;
  const top = useMemo(() => ({ get current() { return lists.current[shown.current] ?? null; } }), []);
  useScrollToTop(top as never);
  const pickWho = useCallback((w: string) => { haptic.tick(); setWho(w); }, []);
  return (
    <View style={{ flex: 1 }}>
      <PhoneHeader title="To-dos" small actions={[
        { label: "Search", icon: "search", onPress: () => router.push("/search") },
        { label: "Add a to-do", icon: "add", onPress: () => router.push(addSheet("todo") as never) },
      ]} />
      <View style={{ paddingHorizontal: touch.pad, paddingTop: 4, paddingBottom: 10 }}><Seg label="Show" value={view} options={VIEWS} onChange={setView} /></View>
      <Who view={view} who={who} onWho={pickWho} />
      {/* which one shows is all that changes here: a list is not told, so none is drawn again */}
      <KeptViews on={view} views={VIEWS.map(([v]) => [v, v === view || drawn.includes(v) ? <List view={v} who={v === view ? who : settledWho} act={act} lists={lists} /> : null])} />
    </View>
  );
}

/** Whose to-dos show: everyone's, or one person's, in a row to slide along. */
const Who = memo(function Who({ view, who, onWho }: { view: Tab; who: string; onWho: (w: string) => void }) {
  const q = useNotes({ place: "todos", pageId: null, todoView: useDeferredValue(view), todoWho: "", treeShowDone: false });
  if (!q.data || q.data.whoChips.length <= 2) return null;
  return (
    <ScrollView horizontal role="group" aria-label="Assignee" showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 8, paddingHorizontal: touch.pad, paddingBottom: 6 }}>
      {q.data.whoChips.map(([w, label, n]) => <Chip key={w} text={label} count={n} on={w === who} onPress={() => onWho(w)} />)}
    </ScrollView>
  );
});

const List = memo(function List({ view, who, act, lists }: { view: Tab; who: string; act: Actions; lists: RefObject<Lists> }) {
  const t = useTheme();
  // the chip lights up at once; the list follows
  const shownWho = useDeferredValue(who);
  const q = useNotes({ place: "todos", pageId: null, todoView: view, todoWho: shownWho, treeShowDone: false });
  const v = q.waiting ? undefined : q.data;
  const sections = useMemo(() => (v ? sectionsOf(v) : []), [v]);
  const refresh = useRefresh();
  const today = v?.today ?? "", unlocks = v?.unlocks;
  const row = useCallback(({ item }: { item: NoteRow }) => <PhoneTodoRow r={item} today={today} unlocks={unlocks?.get(item.id) ?? 0} act={act} />, [today, unlocks, act]);
  return (
      // another person's list is another list: from its top, and without comparing it to this one row by row
      <SectionList<NoteRow, Section> key={shownWho} ref={((x: ComponentRef<typeof SectionList> | null) => { lists.current[view] = x; }) as never} sections={sections} keyExtractor={(r) => r.id} renderItem={row} stickySectionHeadersEnabled={false}
        initialNumToRender={11} maxToRenderPerBatch={10} windowSize={7} refreshControl={refresh as never} contentContainerStyle={{ paddingHorizontal: touch.pad, paddingBottom: 24 }}
        renderSectionHeader={({ section: s }) => (s.title ? <View><Group title={s.title} count={s.count} hint={s.hint} />{s.about ? <Meta>{s.about}</Meta> : null}</View> : null)}
        ListHeaderComponent={q.error ? <View style={{ gap: 6 }}><Meta>{errorText(q.error)}</Meta><Btn text="Retry" onPress={() => void q.refetch()} /></View> : undefined}
        ListEmptyComponent={v ? <Text style={{ color: t.muted, fontSize: 16, textAlign: "center", paddingTop: 56 }}>{v.body.type === "empty" ? v.body.text : "Nothing to do."}</Text> : q.error ? <></> : <Busy />} />
  );
});

function sectionsOf(v: NotesView): Section[] {
  const b = v.body;
  const some = (key: string, title: string, data: NoteRow[]): Section[] => (data.length ? [{ key, title, count: data.length, data }] : []);
  return [
    ...some("expired", "Needs a decision", v.expired).map((s) => ({ ...s, about: "Their events have passed and they were never finished. Mark each done, archive it, delete it, or move its event." })),
    ...(b.type === "open" ? [...some("taken", "In progress", b.taken), ...some("ready", "Ready to start", b.ready), ...some("later", "Starts later", b.later), ...some("waiting", "Waiting on others", b.waiting)]
      : b.type === "plan" ? b.steps.map(({ n, rows }) => ({ key: `step${n}`, title: `Step ${n + 1}`, hint: n === 0 ? "can start now" : `after step ${n}`, data: rows }))
      : b.type === "list" ? [{ key: "list", data: b.rows }] : []),
  ];
}
