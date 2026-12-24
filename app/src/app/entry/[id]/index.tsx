// One entry that is not a page: a to-do (status, its chain, what it waits on), or a person, place or org (their events). A page
// opens as a page.
import { useQuery } from "@tanstack/react-query";
import { Link, Redirect, useLocalSearchParams, usePathname, useRouter } from "expo-router";
import type { ReactNode } from "react";
import { Text, View } from "react-native";
import { errorText, useTodoActions } from "../../../core/notes";
import { entryPath } from "../../../core/markdown";
import { ApiError, ago, analyseTodos, api, cap, isPageKind, localStamps, plain, withoutRoles, type EntityDetail, type TodoRef, type TreeNode } from "../../../core/shared";
import { AddForm } from "../../../ui/AddForm";
import { Btn, Group, Meta, PressRow, Tag } from "../../../ui/bits";
import { NotLoaded } from "../../../ui/NotLoaded";
import { addSheet, usePhone, type MenuAction } from "../../../ui/phone";
import { dueWords } from "../../../core/nice-dates";
import { today } from "../../../core/today";
import { confirm } from "../../../ui/confirm";
import { Backlinks, EventList, Notice, Trail } from "../../../ui/entry-bits";
import { EntryExtraInfo } from "../../../ui/extra";
import { Markdown } from "../../../ui/Markdown";
import { AddPhoto, Picture } from "../../../ui/Picture";
import { Screen } from "../../../ui/Screen";
import { useSay } from "../../../ui/status";
import { size, useTheme } from "../../../ui/theme";
import { TicketLog } from "../../../ui/EventRow";
import { laneLook, useLanes } from "../../../core/lanes";
import { Busy } from "../../../ui/Busy";
import { WithExplorer, notesPath } from "../../../ui/Explorer";

const PEOPLE = ["person", "place", "org"];

export default function Entry() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const lanes = useLanes();
  const router = useRouter();
  const say = useSay();
  const act = useTodoActions(say);
  // opened inside the Notes tab (/notes/entry/<id>), a renamed entry stays inside it
  const inNotes = usePathname().startsWith("/notes/");
  const phone = usePhone();
  const q = useQuery({
    queryKey: ["entity", id],
    queryFn: async () => {
      const en = await api.entity(id);
      // Where it sits and what is nested in it, and the to-do chain: best effort, the page shows without them.
      const [graph, tree] = await Promise.all([
        en.kind === "todo" ? api.todoGraph().catch(() => null) : null,
        api.tree(en.id).catch(() => null),
      ]);
      return { en, chain: graph ? analyseTodos(graph) : null, tree };
    },
  });
  const gone = q.error instanceof ApiError && q.error.status === 404;
  // in the phone app a page that was read before stays when it can't be read again: a connection comes and goes
  if (q.error && (gone || !phone || !q.data)) {
    if (phone && !gone) return <Screen title=""><NotLoaded error={q.error} onRetry={() => void q.refetch()} /></Screen>;
    return <Screen title={gone ? "Not found" : "Couldn't load it"}><Meta>{gone ? "This entry no longer exists." : errorText(q.error)}</Meta>{gone ? null : <Btn text="Retry" onPress={() => void q.refetch()} />}</Screen>;
  }
  if (!q.data) return <Screen title="…"><Busy /></Screen>;
  const { en, chain, tree } = q.data;
  // Pages open as pages; a renamed entry has a new id, so the old address shows the new one.
  if (isPageKind(en.kind) || en.id !== id) return <Redirect href={(inNotes ? notesPath : entryPath)(en.kind, en.id) as never} />;
  const isNote = !PEOPLE.includes(en.kind);
  const meta = (en.meta ?? {}) as { tags?: string[]; status?: string; due?: string; assignee?: string; claimed_by?: string; claimed_at?: string };
  const status = meta.status ?? "open";
  const trail = tree?.ancestors.length ? tree.ancestors : en.project ? [{ id: en.project.id, name: en.project.name, kind: en.project.kind === "event" ? "event" : "project" }] : [];
  const inside = tree ? withoutRoles(tree.children) : [];
  // a to-do keeps its own log (a "log" note under it) when it is a work ticket: shown here in place
  const ownLog = en.kind === "todo" ? (tree?.children ?? []).find((c) => c.subkind === "log") : undefined;
  const remove = async () => {
    if (!(await confirm(`Delete "${plain(en.name)}"? Recent changes can undo it.`, "Delete"))) return;
    act.remove(en.id);
    router.back();
  };
  const info = en.kind === "todo" ? [
    status === "archived" ? "Archived" : status === "done" ? "Done" : status === "in_progress" ? `In progress${meta.claimed_by ? ` with ${meta.claimed_by}` : ""}${meta.claimed_at ? ` for ${ago(meta.claimed_at)}` : ""}` : en.expired ? "Expired" : "Open",
    meta.assignee ? `for ${cap(meta.assignee)}` : "",
    (en.due_effective ?? meta.due) ? `due ${en.due_effective ?? meta.due}` : "",
    en.lane ? `on the timeline in ${laneLook(lanes, en.lane, t).label}` : "",
  ].filter(Boolean).join(" · ") : "";
  const open = status === "open" || status === "in_progress";
  const release = async () => {
    if (!(en as { claimed?: { stale?: boolean } }).claimed?.stale && !(await confirm("An assistant took this recently and may still be working on it. Release it anyway?", "Release"))) return;
    act.setDone({ id: en.id, meta: en.meta as Record<string, unknown> }, false);
  };
  const edit = () => router.push(`/entry/${encodeURIComponent(en.id)}/edit` as never);
  // what is under the buttons is the same everywhere; `add` is the web's form
  const rest = (add: ReactNode) => (
    <>
      {en.kind === "todo" && en.expired ? <Notice><Text style={{ color: t.ink }}>This event has passed and the task was never finished. Mark it done, or delete it, or move the event if it is still on.</Text></Notice> : null}
      {en.kind === "todo" ? (chain?.isOpen(en.id) ? <Chain id={en.id} chain={chain} /> : <Refs en={en} />) : null}
      <Picture id={en.id} meta={en.meta} />
      <EntryExtraInfo id={en.id} />
      {en.detail ? <Markdown text={en.subkind === "log" || en.subkind === "decisions" ? localStamps(en.detail) : en.detail} mentions={en.mentions} /> : null}
      {ownLog ? <View><Group title="Log" /><TicketLog id={ownLog.id} /></View> : null}
      {inside.length ? <View><Group title="Inside this" /><Compact nodes={inside} depth={0} /></View> : null}
      {add}
      {!isNote ? <EventList title="On the timeline" list="on-timeline" events={en.events} /> : null}
      <Backlinks items={en.backlinks} />
      <AddPhoto id={en.id} meta={en.meta} />
      <Meta>Confidence: {en.confidence}{en.source ? ` · Source: ${en.source}` : ""}</Meta>
    </>
  );
  // The phone app: Edit in the header, the rest behind "…", and one thing to press in the page: done, for a to-do.
  if (phone) {
    const addStep = () => router.push(addSheet("todo", { id: en.id, name: plain(en.name) }) as never);
    const due = en.due_effective ?? meta.due;
    const facts = [
      en.kind === "todo" ? info.split(" · ")[0] : cap(en.subkind || en.kind),
      en.kind === "todo" && due ? `due ${dueWords(due, today())}` : "",
      en.kind === "todo" && meta.assignee ? cap(meta.assignee) : "",
      en.lane ? laneLook(lanes, en.lane, t).label : "",
      (en as { private?: boolean }).private ? "private" : "",
      ...(meta.tags ?? []).map((x) => `#${x}`),
    ].filter(Boolean).join(" · ");
    const menu: MenuAction[] = [
      { id: "add", title: en.kind === "todo" ? "Add a step" : "Add a to-do", run: addStep },
      ...(en.kind === "todo" && status === "open" ? [{ id: "claim", title: "Claim", run: () => act.claim(en.id) }] : []),
      ...(en.kind === "todo" && status === "in_progress" ? [{ id: "release", title: "Release", run: () => void release() }] : []),
      ...(isNote ? [{ id: "delete", title: "Delete…", danger: true, run: () => void remove() }] : []),
    ];
    return (
      <Screen title={plain(en.name)} heading={<Trail items={trail} label="Where this is" />} actions={[{ label: "Edit", icon: "edit", onPress: edit }]} menu={menu}>
        <Text style={{ color: t.ink2, fontSize: 15, marginTop: -6 }}>{facts}</Text>
        {en.kind === "todo" ? <Btn text={open ? "Mark done" : "Reopen"} tone={open ? "primary" : undefined} disabled={act.pending} onPress={() => act.setDone({ id: en.id, meta: en.meta as Record<string, unknown> }, open)} /> : null}
        {rest(null)}
      </Screen>
    );
  }
  const screen = (toggle: ReactNode) => (
    <Screen title={plain(en.name)}>
      <Trail items={trail} label="Where this is" />
      <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
        <Tag text={en.subkind ? `${en.kind} · ${en.subkind}` : en.kind} />
        {(en as { private?: boolean }).private ? <Tag text="private" /> : null}
        {(meta.tags ?? []).map((x) => <Tag key={x} text={x} />)}
      </View>
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        {en.kind === "todo" ? <Btn text={open ? "Mark done" : "Reopen"} tone="primary" disabled={act.pending}
          onPress={() => act.setDone({ id: en.id, meta: en.meta as Record<string, unknown> }, open)} /> : null}
        {en.kind === "todo" && status === "open" ? <Btn text="Claim" onPress={() => act.claim(en.id)} disabled={act.pending} /> : null}
        {en.kind === "todo" && status === "in_progress" ? <Btn text="Release" disabled={act.pending} onPress={release} /> : null}
        <Btn text="Edit" onPress={edit} />
        {isNote ? <Btn text="Delete" tone="danger" onPress={remove} /> : null}
        {toggle}
      </View>
      {info ? <Text style={{ color: t.ink2 }}>{info}</Text> : null}
      {rest(<AddForm key={en.id} placeholder={en.kind === "todo" ? "Add a step (a to-do inside this one)…" : "Add a to-do here…"} kinds={["todo"]}
        onAdd={(e) => act.add({ kind: "todo", name: e.name, parent_id: en.id, meta: { status: "open" } })} />)}
    </Screen>
  );
  // a person, place or org (any entry but a to-do) has the note explorer beside it, with its folder open
  return en.kind === "todo" ? screen(null) : <WithExplorer currentId={en.id}>{screen}</WithExplorer>;
}

function Chain({ id, chain }: { id: string; chain: ReturnType<typeof analyseTodos> }) {
  const t = useTheme();
  const before = chain.upstream(id);
  const after = chain.downstream(id);
  const phone = usePhone();
  const router = useRouter();
  const steps = (ids: string[]) => ids.sort((a, b) => chain.level.get(a)! - chain.level.get(b)! || chain.name(a).localeCompare(chain.name(b))).map((cid) => phone ? (
    <PressRow key={cid} onPress={() => router.push(entryPath("todo", cid) as never)} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
      <Text style={{ color: t.muted, fontSize: size.small, width: 18, textAlign: "center" }}>{chain.level.get(cid)! + 1}</Text>
      <Text style={{ flex: 1, color: t.ink, fontSize: size.body }}>{plain(chain.name(cid))}</Text>
    </PressRow>
  ) : (
    <View key={cid} role="listitem" style={{ flexDirection: "row", gap: 8, paddingVertical: 2 }}>
      <Meta>step {chain.level.get(cid)! + 1}</Meta>
      <Link href={entryPath("todo", cid) as never} style={{ color: t.accent }}>{plain(chain.name(cid))}</Link>
    </View>
  ));
  return (
    <View style={{ gap: 4 }}>
      <Meta>Step {chain.level.get(id)! + 1}: {before.length ? `${before.length} to finish first` : "can start now"}{after.length ? `, ${after.length} waiting on it` : ""}.</Meta>
      {before.length ? <><Group title="Needs first, in order" /><View role="list">{steps(before)}</View></> : null}
      {after.length ? <><Group title="Unlocks" /><View role="list">{steps(after)}</View></> : null}
    </View>
  );
}

function Refs({ en }: { en: EntityDetail }) {
  const t = useTheme();
  const phone = usePhone();
  const router = useRouter();
  const ref = (b: TodoRef) => {
    const open = b.status === "open" || b.status === "in_progress";
    if (phone) {
      return (
        <PressRow key={b.id} onPress={() => router.push(entryPath("todo", b.id) as never)} style={{ justifyContent: "center" }}>
          <Text style={{ color: open ? t.ink : t.muted, fontSize: size.body, textDecorationLine: open ? "none" : "line-through" }}>{plain(b.name)}</Text>
        </PressRow>
      );
    }
    return (
      <View key={b.id} role="listitem" style={{ flexDirection: "row", gap: 6 }}>
        <Link href={entryPath("todo", b.id) as never} style={{ color: t.accent, textDecorationLine: open ? "none" : "line-through" }}>{plain(b.name)}</Link>
        {open ? null : <Meta>{b.status}</Meta>}
      </View>
    );
  };
  return (
    <>
      {en.blockers?.length ? <><Group title="Waiting on" /><View role="list">{en.blockers.map(ref)}</View></> : null}
      {en.blocks?.length ? <><Group title="Blocking" /><View role="list">{en.blocks.map(ref)}</View></> : null}
    </>
  );
}

function Compact({ nodes, depth }: { nodes: TreeNode[]; depth: number }) {
  const t = useTheme();
  const phone = usePhone();
  const router = useRouter();
  return (
    <View role="list">
      {nodes.map((n) => {
        const done = n.kind === "todo" && n.status !== "open" && n.status !== "in_progress";
        if (phone) {
          return (
            <View key={n.id} role="listitem">
              <PressRow onPress={() => router.push(entryPath(n.kind, n.id) as never)} style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 16 + depth * 20 }}>
                {n.kind === "todo" ? <View style={{ width: 16, height: 16, borderRadius: 8, borderWidth: 1.5, borderColor: done ? t.accent : t.axis, backgroundColor: done ? t.accent : "transparent" }} /> : null}
                <Text style={{ flex: 1, color: done ? t.muted : t.ink, fontSize: size.body, textDecorationLine: done ? "line-through" : "none" }}>{plain(n.name)}</Text>
              </PressRow>
              {n.children.length ? <Compact nodes={n.children} depth={depth + 1} /> : null}
            </View>
          );
        }
        return (
          <View key={n.id} role="listitem">
            <View style={{ flexDirection: "row", gap: 6, paddingLeft: depth * 16, paddingVertical: 2 }}>
              {n.kind === "todo" ? <Text style={{ color: t.muted }}>{done ? "☑" : "☐"}</Text> : null}
              <Link href={entryPath(n.kind, n.id) as never} style={{ color: done ? t.muted : t.ink, textDecorationLine: done ? "line-through" : "none" }}>{plain(n.name)}</Link>
              {n.kind !== "todo" ? <Tag text={n.kind} /> : null}
            </View>
            {n.children.length ? <Compact nodes={n.children} depth={depth + 1} /> : null}
          </View>
        );
      })}
    </View>
  );
}
