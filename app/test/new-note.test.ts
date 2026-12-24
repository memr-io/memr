import { test } from "node:test";
import assert from "node:assert/strict";
import { EMPTY_NOTE, insideOptions, newJournal, newNote, noteForm } from "../src/core/new-note.ts";
import { allowedPageKinds } from "../src/lib/notes-data.ts";
import type { Limits } from "../src/lib/api.ts";

const all = { name: " Sam ", subkind: " friend ", tags: "bass, , pal ", inside: "project:acme", detail: "Hi\n", day: "2026-12-23" };

test("only what the type's form shows is sent", () => {
  assert.deepEqual(newNote("person", all), { kind: "person", name: "Sam", subkind: "friend", meta: { tags: ["bass", "pal"] }, detail: "Hi" });
  assert.deepEqual(newNote("place", all), { kind: "place", name: "Sam", subkind: "friend", detail: "Hi" });
  assert.deepEqual(newNote("project", all), { kind: "project", name: "Sam", parent_id: "project:acme", detail: "Hi" });
});

test("what was left empty is not sent", () => {
  for (const kind of ["project", "note", "topic", "goal", "person", "place", "org"]) assert.deepEqual(newNote(kind, { ...EMPTY_NOTE, name: "X" }), { kind, name: "X" });
});

test("a journal entry is its line, its day and its details; the day is today when left empty", () => {
  assert.deepEqual(newJournal(all), ["Sam", "2026-12-23", "Hi"]);
  const [text, day, ...rest] = newJournal({ ...EMPTY_NOTE, name: " Tacos " });
  assert.equal(text, "Tacos");
  assert.match(day, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(rest, []);
});

test("a type without a form of its own gets a note's", () => {
  assert.equal(noteForm("recipe").title, "Recipe");
  assert.equal(noteForm("recipe").inside, true);
});

test("the notes to put it in come in outline order, set in by level", () => {
  const n = (id: string, children: ReturnType<typeof leaf>[] = []) => ({ ...leaf(id), children });
  const leaf = (id: string) => ({ id, name: id.toUpperCase(), snippet: "", kind: "project", direct: 0, open: 0, children: [] as never[] });
  assert.deepEqual(insideOptions([n("a", [leaf("b")]), n("c")] as never), [["a", "A"], ["b", "\u2003B"], ["c", "C"]]);
});

test("a memory cannot be added as a note, whatever the plan", () => {
  assert.deepEqual(allowedPageKinds(null), ["project", "note", "topic", "goal"]);
  assert.deepEqual(allowedPageKinds({ allowed_kinds: ["note", "memory"] } as Limits), ["note"]);
});
