// The to-do and page lists as queries and mutations. Loading and deriving are ui/src/notes-data.ts, shared with the old app.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, api, caps, deriveNotes, loadNotesData, withStatus, type NoteRow, type NotesSpec, type TodoView } from "./shared";
import { today } from "./today";

export type ListSpec = { place: "todos" | "pages"; pageId: string | null; todoView: TodoView; todoWho: string; treeShowDone: boolean };

const fullSpec = (s: ListSpec): NotesSpec => ({ ...s, tasksMode: true, hosted: caps().mode !== "selfhost" });

/** A list view's data, loaded and derived. Everything under the "notes" key is re-read after any write. */
export function useNotes(spec: ListSpec) {
  return useQuery({
    queryKey: ["notes", spec],
    queryFn: async () => {
      const s = fullSpec(spec);
      return deriveNotes(await loadNotesData(api, s), s, today());
    },
    placeholderData: (prev) => prev,
  });
}

export const errorText = (e: unknown): string => (e instanceof ApiError ? e.problems.join("; ") : e instanceof Error ? e.message : String(e));

/** The writes a list row can make. Each re-reads the lists when it lands; `onDone` gets a line for the status bar. */
export function useTodoActions(onDone: (text: string, isError?: boolean) => void) {
  const qc = useQueryClient();
  const run = useMutation({
    mutationFn: async (f: () => Promise<string>) => f(),
    onSuccess: (text) => onDone(text),
    onError: (e) => onDone(errorText(e), true),
    onSettled: () => qc.invalidateQueries(),
  });
  const metaOf = async (r: Pick<NoteRow, "id"> & { meta?: Record<string, unknown> }) => r.meta ?? ((await api.entity(r.id)).meta as Record<string, unknown>);
  return {
    pending: run.isPending,
    setDone: (r: Pick<NoteRow, "id"> & { meta?: Record<string, unknown> }, done: boolean) =>
      run.mutate(async () => { await api.editEntity(r.id, { meta: withStatus(await metaOf(r), done ? "done" : "open") }); return done ? "Done" : "Reopened"; }),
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
