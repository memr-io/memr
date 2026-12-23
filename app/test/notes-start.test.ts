import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveNotes, startOf, type NotesData, type NotesSpec } from "../src/lib/notes-data.ts";
import type { NoteRow } from "../src/lib/api.ts";

const row = (id: string, start?: string, extra: Partial<NoteRow> = {}): NoteRow => ({
  id, kind: "todo", name: id, snippet: "", status: "open", due: null, tags: null, meta: start ? { status: "open", start } : { status: "open" }, updated: "2026-12-01", ...extra,
});
const data = (rows: NoteRow[]): NotesData => ({ rows, graph: null, limits: null, openTodos: rows, scope: null, gone: false, tree: null, roleText: new Map() });
const spec: NotesSpec = { place: "todos", todoView: "open", todoWho: "", treeShowDone: false, pageId: null, tasksMode: true, hosted: false };

test("a to-do whose start date is after today is not ready: it sits under Starts later, soonest first", () => {
  const rows = [row("none"), row("past", "2026-01-01"), row("today", "2026-12-20"), row("this-month", "2026-12"), row("next-year", "2027"), row("next-week", "2026-12-27"),
    row("later-blocked", "2027-03-01", { blocked_by: [{ id: "none", name: "none" }] })];
  const v = deriveNotes(data(rows), spec, "2026-12-20");
  assert.equal(v.body.type, "open");
  if (v.body.type !== "open") return;
  assert.deepEqual(v.body.ready.map((r) => r.id).sort(), ["none", "past", "this-month", "today"]);
  assert.deepEqual(v.body.later.map((r) => r.id), ["next-week", "next-year"]);
  // a blocked one still waits on its blocker, whatever its start
  assert.deepEqual(v.body.waiting.map((r) => r.id), ["later-blocked"]);
});

test("startOf reads the start from the row's meta, and nothing else", () => {
  assert.equal(startOf(row("a", "2027-01-05")), "2027-01-05");
  assert.equal(startOf(row("b")), null);
  assert.equal(startOf(row("c", undefined, { meta: { start: "" } })), null);
  assert.equal(startOf(row("d", undefined, { meta: { start: 5 } })), null);
});
