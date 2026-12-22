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
import { Btn, Group, Meta, Tag } from "../../../ui/bits";
import { confirm } from "../../../ui/confirm";
import { Backlinks, EventRows, Notice, Trail } from "../../../ui/entry-bits";
import { EntryExtraInfo } from "../../../ui/extra";
import { Markdown } from "../../../ui/Markdown";
import { Picture } from "../../../ui/Picture";
import { Screen } from "../../../ui/Screen";
import { useSay } from "../../../ui/status";
import { useTheme } from "../../../ui/theme";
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
  if (q.error) {
    const gone = q.error instanceof ApiError && q.error.status === 404;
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
  const screen = (toggle: ReactNode) => (
    <Screen title={plain(en.name)}>
      <Trail items={trail} label="Where this is" />
      <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
        <Tag text={en.subkind ? `${en.kind} · ${en.subkind}` : en.kind} />
        {(en as { private?: boolean }).private ? <Tag text="private" /> : null}
        {(meta.tags ?? []).map((x) => <Tag key={x} text={x} />)}
      </View>
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        {en.kind === "todo" ? <Btn text={status === "open" || status === "in_progress" ? "Mark done" : "Reopen"} tone="primary" disabled={act.pending}
          onPress={() => act.setDone({ id: en.id, meta: en.meta as Record<string, unknown> }, status === "open" || status === "in_progress")} /> : null}
        {en.kind === "todo" && status === "open" ? <Btn text="Claim" onPress={() => act.claim(en.id)} disabled={act.pending} /> : null}
        {en.kind === "todo" && status === "in_progress" ? <Btn text="Release" disabled={act.pending} onPress={async () => {
          if (!(en as { claimed?: { stale?: boolean } }).claimed?.stale && !(await confirm("An assistant took this recently and may still be working on it. Release it anyway?", "Release"))) return;
          act.setDone({ id: en.id, meta: en.meta as Record<string, unknown> }, false);
        }} /> : null}
        <Btn text="Edit" onPress={() => router.push(`/entry/${encodeURIComponent(en.id)}/edit` as never)} />
        {isNote ? <Btn text="Delete" tone="danger" onPress={remove} /> : null}
        {toggle}
      </View>
      {info ? <Text style={{ color: t.ink2 }}>{info}</Text> : null}
      {en.kind === "todo" && en.expired ? <Notice><Text style={{ color: t.ink }}>This event has passed and the task was never finished. Mark it done, or delete it, or move the event if it is still on.</Text></Notice> : null}
      {en.kind === "todo" ? (chain?.isOpen(en.id) ? <Chain id={en.id} chain={chain} /> : <Refs en={en} />) : null}
      <Picture id={en.id} meta={en.meta} />
      <EntryExtraInfo id={en.id} />
      {en.detail ? <Markdown text={en.subkind === "log" || en.subkind === "decisions" ? localStamps(en.detail) : en.detail} mentions={en.mentions} /> : null}
      {ownLog ? <View><Group title="Log" /><TicketLog id={ownLog.id} /></View> : null}
      {inside.length ? <View><Group title="Inside this" /><Compact nodes={inside} depth={0} /></View> : null}
      <AddForm key={en.id} placeholder={en.kind === "todo" ? "Add a step (a to-do inside this one)…" : "Add a to-do here…"} kinds={["todo"]}
        onAdd={(e) => act.add({ kind: "todo", name: e.name, parent_id: en.id, meta: { status: "open" } })} />
      {!isNote ? <View><Group title="On the timeline" />{en.events.length ? <EventRows events={en.events} /> : <Meta>Nothing yet.</Meta>}</View> : null}
      <Backlinks items={en.backlinks} />
      <Meta>Confidence: {en.confidence}{en.source ? ` · Source: ${en.source}` : ""}</Meta>
    </Screen>
  );
  // a person, place or org (any entry but a to-do) has the note explorer beside it, with its folder open
  return en.kind === "todo" ? screen(null) : <WithExplorer currentId={en.id}>{screen}</WithExplorer>;
}

function Chain({ id, chain }: { id: string; chain: ReturnType<typeof analyseTodos> }) {
  const t = useTheme();
  const before = chain.upstream(id);
  const after = chain.downstream(id);
  const steps = (ids: string[]) => ids.sort((a, b) => chain.level.get(a)! - chain.level.get(b)! || chain.name(a).localeCompare(chain.name(b))).map((cid) => (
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
  const ref = (b: TodoRef) => {
    const open = b.status === "open" || b.status === "in_progress";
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
  return (
    <View role="list">
      {nodes.map((n) => {
        const done = n.kind === "todo" && n.status !== "open" && n.status !== "in_progress";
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
