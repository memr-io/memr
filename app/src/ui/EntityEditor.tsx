// Edit any entry that is not an event: a person, place or org (name, type, write-up), or a note such as a to-do or page (name,
// tags, write-up; a to-do adds status, due date, assignee, project and what it waits on). Rarer fields sit under "More options".
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { errorText } from "../core/notes";
import { entryPath } from "../core/markdown";
import { useFormOpen } from "../core/live";
import { privateAllowed, useLaneChoices } from "../core/editing";
import { ApiError, CONFIDENCE, SUBKIND_HINT, VISIBILITY, api, entityChanges, isLifeEntity, withStatus, type EntityDetail } from "../core/shared";
import { Btn, Chip, Meta } from "./bits";
import { usePhone } from "./phone";
import { EditorChrome } from "./PhoneScreen";
import { CheckField, Choice, DateField, Field, Input, More, Problems, TitleInput } from "./form";
import { MdEditor } from "./MdEditor";
import { PickField } from "./PickField";
import { useSay } from "./status";
import { confirm } from "./confirm";
import { deleteEntry, describeTies, mergeEntry, tiesOf } from "../lib/merge";

const IMPORTANCE: [number, string][] = Array.from({ length: 10 }, (_, i) => [10 - i, String(10 - i)]);

/** For a to-do: the open to-dos it could wait on, the projects it could sit in, and the names already used as assignees. */
function useTodoChoices(en: EntityDetail) {
  return useQuery({
    queryKey: ["todo-choices", en.id],
    enabled: en.kind === "todo",
    queryFn: async () => {
      const [open, projects, every] = await Promise.all([
        api.notes("todo", "open,in_progress").catch(() => []),
        api.notes("project").catch(() => []),
        api.notes("todo", "open,in_progress,done,archived").catch(() => []),
      ]);
      const have = new Map((en.blockers ?? []).map((b) => [b.id, b.name]));
      const blockers = [...open.map((n) => ({ id: n.id, name: n.name })), ...[...have].filter(([id]) => !open.some((n) => n.id === id)).map(([id, name]) => ({ id, name }))]
        .filter((o) => o.id !== en.id).sort((a, b) => a.name.localeCompare(b.name));
      const projectList = projects.map((p) => ({ id: p.id, name: p.name }));
      if (en.project && en.project.kind !== "event" && !projectList.some((p) => p.id === en.project!.id)) projectList.push({ id: en.project.id, name: en.project.name });
      const assignees = [...new Set(every.map((r) => (r.assignee ?? "").toLowerCase()).filter(Boolean))].sort();
      return { blockers, projects: projectList, assignees };
    },
  });
}

/** What it is called in "Delete this …": its kind for people, places, orgs and to-dos, else "page". */
const noun = (kind: string) => (kind === "todo" ? "to-do" : isLifeEntity(kind) ? kind : "page");

/** Entries of the same kind this one could be merged into, by name. */
function useMergeChoices(en: EntityDetail, on: boolean) {
  return useQuery({
    queryKey: ["merge-choices", en.id],
    enabled: on,
    queryFn: async () => {
      const rows = isLifeEntity(en.kind)
        ? (await api.entities()).filter((e) => e.kind === en.kind)
        : await api.notes(en.kind, en.kind === "todo" ? "open,in_progress,done,archived" : undefined);
      return rows.filter((r) => r.id !== en.id).map((r) => ({ id: r.id, name: r.name })).sort((a, b) => a.name.localeCompare(b.name));
    },
  });
}

/** Delete this entry, or merge it into another of its kind; each says first what links to it. */
function DeleteOrMerge({ en, onProblems, leave }: { en: EntityDetail; onProblems: (p: string[]) => void; leave: (go: () => void) => void }) {
  const router = useRouter();
  const qc = useQueryClient();
  const say = useSay();
  const phone = usePhone();
  const [merging, setMerging] = useState(false);
  const [into, setInto] = useState("");
  const [busy, setBusy] = useState(false);
  const ties = useQuery({ queryKey: ["ties", en.id], queryFn: () => tiesOf(api, en) });
  const targets = useMergeChoices(en, merging);
  const what = noun(en.kind);
  const t = ties.data;
  async function run(f: () => Promise<string>) {
    setBusy(true);
    try {
      say(await f());
      // Everything else is re-read; what was about the deleted entry is not (it would only answer "not found").
      await qc.invalidateQueries({ predicate: (q) => !q.queryKey.includes(en.id) });
      const home = isLifeEntity(en.kind) ? `/notes?type=${en.kind}` : en.kind === "todo" ? "/todos" : "/notes";
      const to = (t?.parent ? entryPath(t.parent.kind, t.parent.id) : home) as never;
      if (phone) leave(() => router.dismissTo(to)); else router.replace(to);
    } catch (err) {
      onProblems(err instanceof ApiError ? err.problems : [errorText(err)]);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    const tt = t ?? (await tiesOf(api, en));
    const inside = tt.children.length ? ` What is inside it moves up to ${tt.parent ? `“${tt.parent.name}”` : "the top level"}.` : "";
    if (!(await confirm(`Delete “${en.name}”? ${describeTies(tt)}${inside} You can undo it from Recent changes.`, "Delete"))) return;
    await run(async () => { await deleteEntry(api, en, tt); return "Deleted. Undo it from Recent changes."; });
  }
  async function merge() {
    const target = targets.data?.find((x) => x.id === into);
    if (!target) return onProblems([`Pick the ${what} to merge it into.`]);
    const tt = t ?? (await tiesOf(api, en));
    if (!(await confirm(`Merge “${en.name}” into “${target.name}”? ${describeTies(tt)} All of that moves to “${target.name}”, then “${en.name}” is deleted. Each step can be undone from Recent changes.`, "Merge"))) return;
    await run(() => mergeEntry(api, en, target, tt));
  }
  const options: [string, string][] = [["", targets.isLoading ? "Loading…" : `Pick a ${what}`], ...(targets.data ?? []).map((x): [string, string] => [x.id, x.name])];
  return (
    <View style={{ gap: 8 }}>
      {t ? <Meta>{describeTies(t)}</Meta> : null}
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <Btn text={`Delete this ${what}…`} tone="danger" disabled={busy} onPress={() => void remove()} />
        <Btn text="Merge into…" disabled={busy} onPress={() => setMerging((x) => !x)} />
      </View>
      {merging ? (
        <Field label="Merge into" hint={`its links, events and what is inside it move to the ${what} you pick, then this one is deleted`}>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <Choice label="Merge into" value={into} options={options} onChange={setInto} />
            <Btn text="Merge" tone="danger" disabled={busy || !into} onPress={() => void merge()} />
          </View>
          {targets.data && !targets.data.length ? <Meta>No other {what} to merge into.</Meta> : null}
        </Field>
      ) : null}
    </View>
  );
}

export function EntityEditor({ en }: { en: EntityDetail }) {
  const router = useRouter();
  const qc = useQueryClient();
  const say = useSay();
  useFormOpen();
  const isNote = !isLifeEntity(en.kind);
  const meta = (en.meta ?? {}) as { tags?: string[]; status?: string; due?: string; start?: string; assignee?: string; done_at?: string };
  const choices = useTodoChoices(en);
  const [f, setF] = useState({
    name: en.name, subkind: en.subkind ?? "", tags: (meta.tags ?? []).join(", "), detail: en.detail ?? "",
    status: meta.status ?? "open", due: meta.due ?? "", start: meta.start ?? "", assignee: meta.assignee ?? "", done_at: (meta.done_at ?? "").slice(0, 10),
    project: en.project?.kind === "event" ? "" : en.project?.id ?? "", blocked_by: [...(en.blocked_by ?? [])],
    confidence: en.confidence, visibility: en.visibility, sensitive: Boolean(en.sensitive),
    private: Boolean((en as { private?: boolean }).private), importance: en.importance ?? 6, source: en.source ?? "",
    lane: en.lane ?? "",
  });
  const laneChoices = useLaneChoices(en.lane);
  const set = <K extends keyof typeof f>(k: K) => (v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const phone = usePhone();
  const [first] = useState(() => JSON.stringify(f));
  // the phone app: where to go now that it is saved (EditorChrome goes, without asking about unsaved changes)
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const leave = (go: () => void) => setLeaving(() => go);
  const [more, setMore] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const back = () => (router.canGoBack() ? router.back() : router.replace(entryPath(en.kind, en.id) as never));

  async function save() {
    const draft: Record<string, unknown> = {
      name: f.name.trim(),
      ...(isNote ? {} : { subkind: f.subkind.trim() || null }),
      detail: f.detail.replace(/\s+$/, ""),
      confidence: f.confidence,
      visibility: f.visibility,
      sensitive: f.sensitive,
      ...(privateAllowed() ? { private: f.private } : {}),
      importance: f.importance || 6,
      source: f.source.trim(),
    };
    if (!draft.name) return setProblems(["A name is needed."]);
    if (f.due && !/^\d{4}-\d{2}-\d{2}$/.test(f.due)) return setProblems(["Due should be a day: YYYY-MM-DD."]);
    if (f.start && !/^\d{4}(-\d{2}(-\d{2})?)?$/.test(f.start)) return setProblems(["Starts should be a day: YYYY-MM-DD."]);
    if (f.status === "done" && f.done_at && !/^\d{4}-\d{2}-\d{2}$/.test(f.done_at)) return setProblems(["Done on should be a day: YYYY-MM-DD."]);
    const next: Record<string, unknown> = { ...(en.meta ?? {}) };
    const tags = f.tags.split(",").map((x) => x.trim()).filter(Boolean);
    if (tags.length) next.tags = tags; else delete next.tags;
    if (en.kind === "todo") {
      // Only an assistant's claim makes a to-do in progress: keep it (and who holds it) untouched, or drop it with any other status.
      Object.assign(next, withStatus(next, f.status || "open"));
      if (next.status !== "in_progress") for (const k of ["claimed_by", "claimed_at", "claimed_seen"]) delete next[k];
      if (f.due) next.due = f.due; else delete next.due;
      if (f.start) next.start = f.start; else delete next.start;
      // Done on (empty: the day it was marked done): a day set here backdates it; the one it had stays as it was.
      if (next.status === "done" && f.done_at) { if (f.done_at !== (meta.done_at ?? "").slice(0, 10)) next.done_at = f.done_at; }
      else delete next.done_at;
      if (f.assignee.trim()) next.assignee = f.assignee.trim().toLowerCase(); else delete next.assignee;
      draft.blocked_by = [...f.blocked_by].sort();
      draft.project = f.project || null;
      draft.lane = f.lane || null;
    }
    draft.meta = next;
    const changes = entityChanges(en, draft);
    if (!Object.keys(changes).length) { if (phone) return leave(back); say("No changes"); return back(); }
    setProblems([]);
    setBusy(true);
    try {
      const saved = await api.editEntity(en.id, changes); // a new name gives it a new id
      say("Saved");
      // back to its page, which reads itself again (and follows a new id)
      if (phone) { void qc.invalidateQueries(); return leave(back); }
      await qc.invalidateQueries();
      router.replace(entryPath(en.kind, saved?.id ?? en.id) as never);
    } catch (err) {
      setProblems(err instanceof ApiError ? err.problems : [errorText(err)]);
    } finally {
      setBusy(false);
    }
  }

  const c = choices.data;
  const statuses: [string, string][] = [["open", "Open"], ...(meta.status === "in_progress" ? [["in_progress", "In progress"] as [string, string]] : []), ["done", "Done"], ["archived", "Archived"]];
  return (
    <View role="form" aria-label={`Edit ${en.kind}`} style={{ gap: phone ? 18 : 12 }}>
      {/* the phone's Save is in the header, so what stopped it is said right under it */}
      {phone ? <Problems list={problems} /> : null}
      <Field label="Name"><TitleInput label="Name" value={f.name} onChangeText={set("name")} /></Field>
      {isNote ? null : <Field label="Type" hint={SUBKIND_HINT[en.kind]}><Input label="Type" value={f.subkind} onChangeText={set("subkind")} /></Field>}
      <Field label="Tags" hint={`comma separated; searched like words, so "wife, spouse" or "kids" make a person easy to find`}>
        <Input label="Tags" value={f.tags} onChangeText={set("tags")} />
      </Field>
      {en.kind === "todo" ? (
        <>
          <View style={{ flexDirection: "row", gap: 12, flexWrap: "wrap" }}>
            <Field label="Status"><Choice label="Status" value={f.status} options={statuses} onChange={set("status")} /></Field>
            {f.status === "done" ? (
              <Field label="Done on" hint="leave empty for the day it was marked done; an earlier day backdates it">
                <DateField label="Done on" value={f.done_at} onChange={set("done_at")} />
              </Field>
            ) : null}
          </View>
          {/* Due and Starts share a row that stretches, so the two fit side by side on a phone; Status (and Done on) sit above them. */}
          <View style={{ flexDirection: "row", gap: 12, flexWrap: "wrap" }}>
            <View style={phone ? styles.phoneCol : styles.dateCol}><Field label="Due"><DateField label="Due" value={f.due} onChange={set("due")} /></Field></View>
            <View style={phone ? styles.phoneCol : styles.dateCol}>
              <Field label="Starts" hint="not ready before">
                <DateField label="Starts" value={f.start} onChange={set("start")} />
              </Field>
            </View>
          </View>
          <Field label="Assignee" hint="who does it: a name, or an assistant such as claude">
            <Input label="Assignee" value={f.assignee} onChangeText={set("assignee")} autoCapitalize="none" />
            {c?.assignees.length ? (
              <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                {c.assignees.map((a) => <Chip key={a} text={a} on={f.assignee.toLowerCase() === a} onPress={() => set("assignee")(f.assignee.toLowerCase() === a ? "" : a)} />)}
              </View>
            ) : null}
          </Field>
          <Field label="Timeline lane" hint="a lane puts this to-do on the timeline, from its first activity until it is done (one to-do per work ticket)">
            <Choice label="Timeline lane" value={f.lane} options={[["", "Not on the timeline"], ...laneChoices]} onChange={set("lane")} />
          </Field>
          <Field label="Project">
            <Choice label="Project" value={f.project} options={[["", "None"], ...(c?.projects ?? []).map((p): [string, string] => [p.id, p.name])]} onChange={set("project")} />
          </Field>
          <Field label="Waiting on" hint="to-dos that must be done first: type to find one">
            <PickField label="Waiting on" options={c?.blockers ?? []} chosen={f.blocked_by} self={en.id} onChange={set("blocked_by")}
              placeholder="Search open to-dos" empty={c && !c.blockers.length ? "No open to-dos to wait on." : undefined} />
          </Field>
        </>
      ) : null}
      <Field label={isNote ? "Detail" : "Write-up"}><MdEditor label={isNote ? "Detail" : "Write-up"} value={f.detail} onChange={set("detail")} rows={9} /></Field>
      <More title="More options" hint="confidence, visibility, source, delete, merge" open={more} onToggle={() => setMore((x) => !x)}>
        <View style={{ flexDirection: "row", gap: 12, flexWrap: "wrap" }}>
          <Field label="Confidence"><Choice label="Confidence" value={f.confidence} options={CONFIDENCE as [EntityDetail["confidence"], string][]} onChange={set("confidence")} /></Field>
          <Field label="Visibility"><Choice label="Visibility" value={f.visibility} options={VISIBILITY as [EntityDetail["visibility"], string][]} onChange={set("visibility")} /></Field>
        </View>
        <CheckField label="Sensitive" value={f.sensitive} onChange={set("sensitive")} />
        {privateAllowed() ? <CheckField label="Private" hint="only you can see it, even in a shared namespace" value={f.private} onChange={set("private")} /> : null}
        <Field label="Importance" hint="1 to 10. More important people and notes come first among similar search matches">
          <Choice label="Importance" value={f.importance} options={IMPORTANCE} onChange={set("importance")} />
        </Field>
        <Field label="Source"><Input label="Source" value={f.source} onChangeText={set("source")} /></Field>
        <Meta>Leave it as it is and you're added to the sources. The kind ({en.kind}) is part of its id and can't change.</Meta>
        {more ? <DeleteOrMerge en={en} onProblems={setProblems} leave={leave} /> : null}
      </More>
      {phone ? <EditorChrome title={`Edit ${noun(en.kind)}`} save="Save" busy={busy} dirty={JSON.stringify(f) !== first} leaving={leaving} onSave={() => void save()} onCancel={back} /> : (
        <>
          <Problems list={problems} />
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Btn text="Save" tone="primary" disabled={busy} onPress={() => void save()} />
            <Btn text="Cancel" onPress={back} />
          </View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  phoneCol: { width: "100%" },
  dateCol: { flexGrow: 1, flexBasis: 150, maxWidth: 210 },
});
