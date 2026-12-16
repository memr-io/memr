// The note explorer's data: top-level projects and notes, a folder per other type with entries, and what opens for the entry being read.
import { test } from "node:test";
import assert from "node:assert/strict";
import { nestProjects } from "../src/lib/projects.ts";
import { FOLDER_PAGE, explorerFolders, explorerTop, folderKind, openFor } from "../src/lib/explorer.ts";

const p = (id, name, kind, parent) => ({ id, name, kind, subkind: null, snippet: "", project: parent ? { id: parent } : null });
const tree = nestProjects([
  p("w", "Work", "project"), p("t1", "Zebra", "topic", "w"), p("n1", "Inbox", "note"), p("t2", "apple", "topic"),
  p("g1", "Run a marathon", "goal"), p("n2", "Minutes", "note", "w"),
], []);
const people = [
  { id: "person:zoe", kind: "person", name: "Zoe" }, { id: "person:ana", kind: "person", name: "ana" }, { id: "org:acme", kind: "org", name: "Acme" },
];

test("the top level is the person's own top-level projects and notes, by name", () => {
  assert.deepEqual(explorerTop(tree).map((n) => n.name), ["Inbox", "Work"]);
  assert.deepEqual(explorerTop(tree).find((n) => n.id === "w").children.map((n) => n.name).sort(), ["Minutes", "Zebra"]);
});

test("one folder per type with entries, people first, each by name with nested ones too; no empty folders", () => {
  const f = explorerFolders(tree, people);
  assert.deepEqual(f.map((x) => [x.label, x.entries.length]), [["People", 2], ["Orgs", 1], ["Topics", 2], ["Goals", 1]]);
  assert.deepEqual(f[0].entries.map((e) => e.name), ["ana", "Zoe"]);
  assert.deepEqual(f[2].entries.map((e) => e.name), ["apple", "Zebra"]);
  assert.equal(f[0].id, "folder:person");
  assert.deepEqual(explorerFolders([], []), []);
  assert.deepEqual(explorerFolders([], [{ id: "x", kind: "widget", name: "W" }]).map((x) => x.label), ["Widgets"]);
});

test("the entry being read opens its branch, or its folder when it is not in the tree", () => {
  const top = explorerTop(tree);
  const f = explorerFolders(tree, people);
  assert.deepEqual(openFor(top, f, "n2"), ["w", "n2"]);
  assert.deepEqual(openFor(top, f, "person:ana"), ["folder:person"]);
  assert.deepEqual(openFor(top, f, "t2"), ["folder:topic"]);
  assert.deepEqual(openFor(top, f, "t1"), ["w", "t1"], "a topic inside a project opens where it sits");
  assert.deepEqual(openFor(top, f, "nope"), []);
  assert.deepEqual(openFor(top, f, undefined), []);
});

test("?type= opens a folder; project, note and nonsense open none", () => {
  assert.equal(folderKind("person"), "person");
  assert.equal(folderKind("place"), "place");
  for (const x of ["project", "note", undefined, "", "a b"]) assert.equal(folderKind(x), "");
  assert.ok(FOLDER_PAGE >= 50);
});
