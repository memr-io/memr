import { test } from "node:test";
import assert from "node:assert/strict";

const { nestProjects, lastLines, pickRoles, withoutRoles, isRole } = await import("../src/lib/projects.ts");

const p = (id, name, parent) => ({ id, name, snippet: "", project: parent ? { id: parent } : null });

test("projects nest under their parent and open counts roll up", () => {
  const tree = nestProjects([p("a", "memr.io"), p("b", "MVP", "a"), p("c", "Roadmap", "a"), p("d", "House")], ["b", "b", "c", "d", null, "nope"]);
  assert.deepEqual(tree.map((n) => [n.name, n.direct, n.open]), [["House", 1, 1], ["memr.io", 0, 3]]);
  assert.deepEqual(tree[1].children.map((n) => [n.name, n.open]), [["MVP", 2], ["Roadmap", 1]]);
});

test("working notes (rules, log...) stay out of the outline, and each page keeps its kind", () => {
  const tree = nestProjects([{ ...p("a", "A"), kind: "memory" }, { ...p("r", "A: rules", "a"), kind: "note", subkind: "rules" }, { ...p("n", "N", "a"), kind: "note" }], []);
  assert.deepEqual(tree.map((x) => [x.kind, x.children.map((c) => c.id)]), [["memory", ["n"]]]);
});

test("a project whose parent is not a project (an event) is a root", () => {
  const tree = nestProjects([p("a", "Trip prep", "ev:trip")], []);
  assert.equal(tree.length, 1);
});

test("a loop of projects does not make them vanish", () => {
  const tree = nestProjects([p("a", "A", "b"), p("b", "B", "a")], ["a"]);
  const ids = []; const walk = (n) => { ids.push(n.id); n.children.forEach(walk); }; tree.forEach(walk);
  assert.deepEqual(ids.sort(), ["a", "b"]);
});

test("lastLines keeps the newest lines and says when it cut", () => {
  assert.deepEqual(lastLines("1\n2\n\n3\n4", 2), { text: "3\n4", cut: true });
  assert.deepEqual(lastLines("1\n2", 5), { text: "1\n2", cut: false });
  assert.deepEqual(lastLines(null, 5), { text: "", cut: false });
});

test("roles are picked by subkind and hidden from the tree", () => {
  const kids = [{ id: "x", subkind: "log" }, { id: "y" }, { id: "z", subkind: "rules" }, { id: "w", subkind: "rules" }];
  const roles = pickRoles(kids);
  assert.equal(roles.rules.id, "z"); assert.equal(roles.log.id, "x"); assert.equal(roles.decisions, undefined);
  const tree = [{ id: "m", subkind: null, children: [{ id: "r", subkind: "rules", children: [] }, { id: "t", subkind: null, children: [] }] }, { id: "s", subkind: "scratch", children: [] }];
  assert.deepEqual(withoutRoles(tree).map((n) => [n.id, n.children.map((c) => c.id)]), [["m", ["t"]]]);
  assert.ok(isRole("scratch") && !isRole("job") && !isRole(null));
});

test("log stamps in UTC show in the reader's time zone; date-only lines stay as they are", async () => {
  const { localStamps } = await import("../src/lib/projects.ts");
  const log = "2026-12-12 (claude-16): Done: keys\n2026-12-14 14:05 UTC (claude-24): Started the calendar\n2026-12-15 03:30 UTC (claude-24): Late one";
  assert.equal(localStamps(log, "America/New_York", "en-US"),
    "2026-12-12 (claude-16): Done: keys\n2026-12-14 9:05 AM (claude-24): Started the calendar\n2026-12-14 10:30 PM (claude-24): Late one");
  assert.equal(localStamps(log, "UTC", "en-GB").split("\n")[1], "2026-12-14 14:05 (claude-24): Started the calendar");
  assert.equal(localStamps("mid-line 2026-12-14 14:05 UTC stays", "UTC"), "mid-line 2026-12-14 14:05 UTC stays");
});

test("pathTo walks from a root down to a page, and is empty for a page not in the outline", async () => {
  const { pathTo } = await import("../src/lib/projects.ts");
  const tree = nestProjects([p("a", "memr.io"), p("b", "MVP", "a"), p("c", "Billing", "b"), p("d", "House")], []);
  assert.deepEqual(pathTo(tree, "c"), ["a", "b", "c"]);
  assert.deepEqual(pathTo(tree, "d"), ["d"]);
  assert.deepEqual(pathTo(tree, "zzz"), []);
});

test("the Notes view's type chips: an unknown type is all, and one type lists its notes from any depth by name", async () => {
  const { noteType, notesOfType } = await import("../src/lib/projects.ts");
  assert.equal(noteType("place"), "place");
  assert.equal(noteType("nonsense"), "");
  assert.equal(noteType(undefined), "");
  const tree = nestProjects([{ ...p("a", "Work"), kind: "project" }, { ...p("b", "Zebra", "a"), kind: "topic" }, { ...p("c", "apple"), kind: "topic" }], []);
  assert.deepEqual(notesOfType(tree, "topic").map((n) => [n.name, n.children.length]), [["apple", 0], ["Zebra", 0]]);
});
