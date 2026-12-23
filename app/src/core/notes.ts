// The to-do and page lists as queries and mutations. Loading and deriving are lib/notes-data.ts.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { ApiError, api, caps, deriveNotes, loadNotesData, withStatus, type NoteRow, type NotesSpec, type NotesView, type TodoView } from "./shared";
import { today } from "./today";

export type ListSpec = { place: "todos" | "pages"; pageId: string | null; todoView: TodoView; todoWho: string; treeShowDone: boolean };

const fullSpec = (s: ListSpec): NotesSpec => ({ ...s, tasksMode: true, hosted: caps().mode !== "selfhost" });

/** What a view downloads. The Open and Plan lists are the same to-dos, and a person's are among everyone's, so changing between those
 *  is worked out from what is here already. */
export const loadOf = (s: ListSpec) => ({ place: s.place, pageId: s.pageId, rows: s.place === "pages" && !s.pageId ? "outline" : s.todoView === "plan" ? "open" : s.todoView });
const query = (spec: ListSpec) => ({
  queryKey: ["notes", loadOf(spec)],
  queryFn: async () => ({ load: JSON.stringify(loadOf(spec)), data: await loadNotesData(api, fullSpec(spec)) }),
});

/** What a view shows of what was read, worked out once however many parts of the screen ask, and kept for as long as the data is. */
const known = new WeakMap<object, Map<string, NotesView>>();
function derived(data: Parameters<typeof deriveNotes>[0], spec: ListSpec, now: string): NotesView {
  const of = known.get(data) ?? new Map<string, NotesView>();
  known.set(data, of);
  const key = JSON.stringify([spec.place, spec.pageId, spec.todoView, spec.todoWho, spec.treeShowDone, now]);
  let v = of.get(key);
  if (!v) { v = deriveNotes(data, fullSpec(spec), now); of.set(key, v); }
  return v;
}

/** A list view's data, loaded and derived. Everything under the "notes" key is re-read after any write. `waiting`: what `data` shows is
 *  still the view before this one, as this one's rows have not arrived. */
export function useNotes(spec: ListSpec) {
  const q = useQuery({ ...query(spec), placeholderData: (prev) => prev });
  const { place, pageId, todoView, todoWho, treeShowDone } = spec;
  const got = q.data, now = today();
  const waiting = !!got && got.load !== JSON.stringify(loadOf(spec));
  const last = useRef<NotesView | undefined>(undefined);
  const data = useMemo(() => (!got ? undefined : waiting ? last.current : derived(got.data, { place, pageId, todoView, todoWho, treeShowDone }, now)),
    [got, waiting, place, pageId, todoView, todoWho, treeShowDone, now]);
  useEffect(() => { last.current = data; }, [data]);
  return { data, waiting, error: q.error, isPending: q.isPending, isFetching: q.isFetching, refetch: q.refetch };
}

/** Reads a view's rows before it is opened, so opening it shows them at once. */
export function useNotesAhead(spec: ListSpec, when: boolean) {
  const qc = useQueryClient();
  const key = JSON.stringify(spec);
  useEffect(() => { if (when) void qc.prefetchQuery(query(JSON.parse(key) as ListSpec)); }, [qc, key, when]);
}

export const errorText = (e: unknown): string => (e instanceof ApiError ? e.problems.join("; ") : e instanceof Error ? e.message : String(e));

/** The writes a list row can make. Each re-reads the lists when it lands; `onDone` gets a line for the status bar, and how to take it back
 *  where that is one step (the phone app offers it). */
export function useTodoActions(onDone: (text: string, isError?: boolean, undo?: () => void) => void) {
  const qc = useQueryClient();
  const run = useMutation({
    mutationFn: async (f: () => Promise<string | { text: string; undo: () => void }>) => f(),
    onSuccess: (r) => (typeof r === "string" ? onDone(r) : onDone(r.text, false, r.undo)),
    onError: (e) => onDone(errorText(e), true),
    onSettled: () => qc.invalidateQueries(),
  });
  const metaOf = async (r: Pick<NoteRow, "id"> & { meta?: Record<string, unknown> }) => r.meta ?? ((await api.entity(r.id)).meta as Record<string, unknown>);
  return {
    pending: run.isPending,
    setDone: (r: Pick<NoteRow, "id"> & { meta?: Record<string, unknown> }, done: boolean) =>
      run.mutate(async () => {
        const was = await metaOf(r);
        await api.editEntity(r.id, { meta: withStatus(was, done ? "done" : "open") });
        // a slip of the thumb is easy: what it was before goes back as it was
        return done ? { text: "Done", undo: () => run.mutate(async () => { await api.editEntity(r.id, { meta: { status: "open", ...was } }); return "Reopened"; }) } : "Reopened";
      }),
    release: (r: NoteRow) =>
      run.mutate(async () => { await api.editEntity(r.id, { meta: withStatus(r.meta, "open") }); return "Released"; }),
    decide: (r: NoteRow, act: "done" | "archive") =>
      run.mutate(async () => { await api.editEntity(r.id, { meta: withStatus(r.meta, act === "done" ? "done" : "archived") }); return act === "done" ? "Done" : "Archived"; }),
    remove: (id: string) => run.mutate(async () => { await api.removeEntity(id); return "Deleted"; }),
    claim: (id: string) =>
      run.mutate(async () => {
        const r = await api.claimTodo(id, "me");
        if (r.claimed) return "Claimed: it shows as in progress with you";
        if (r.reason === "in_progress") throw new Error(`Already taken by ${r.held_by ?? "someone else"}`);
        if (r.reason === "blocked") throw new Error("Blocked: finish what it waits on first");
        throw new Error(`Not claimed: it is ${r.reason ?? "unavailable"}`);
      }),
    add: (e: { kind: string; name: string; parent_id?: string; meta?: Record<string, unknown> }) =>
      run.mutate(async () => { await api.addEntity(e); return "Added"; }),
  };
}
