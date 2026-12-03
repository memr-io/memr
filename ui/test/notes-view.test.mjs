import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({ stdin: { contents: 'export * from "./src/notes-view.ts"; export { ApiError } from "./src/api.ts"; export { configureHost } from "./src/host.ts";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false, platform: "node", define: { __HOSTED__: "true" } });
const nv = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));
nv.configureHost({ api: {}, caps: { mode: "cloud", pictures: true } });
const NOTE_KINDS = [["todo", "To-dos"], ["memory", "Memory"], ["project", "Projects"], ["topic", "Topics"], ["goal", "Goals"], ["note", "Notes"], ["scratch", "Scratch"]];
const never = () => new Promise(() => {});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const row = (id, name, extra = {}) => ({ id, kind: "todo", name, snippet: "", status: "open", due: null, assignee: null, tags: null, meta: {}, blocked_by: [], project: null, updated: "", ...extra });
const spec = (extra = {}) => ({ kind: "todo", todoView: "open", todoWho: "", treeShowDone: false, projectId: null, tasksMode: true, hosted: true, ...extra });
const data = (extra = {}) => ({ rows: [], graph: null, limits: null, openTodos: [], scope: null, gone: false, tree: null, roleText: new Map(), ...extra });
const derive = (d, s = spec()) => nv.deriveNotes(d, s, "2026-11-28", NOTE_KINDS);

// -- derive ---------------------------------------------------------------------------------

test("open to-dos split into ready and waiting, ready ordered by due date then by what they unlock", () => {
  const rows = [row("a", "Later", { due: "2026-12-20" }), row("b", "Soon", { due: "2026-12-01" }), row("c", "Waits", { blocked_by: [{ id: "a", name: "Later" }] }), row("d", "No date")];
  const graph = { nodes: rows.map((r) => ({ id: r.id, name: r.name, status: "open" })), edges: [{ from: "c", to: "a" }] };
  const v = derive(data({ rows, graph }));
  assert.equal(v.body.type, "open");
  assert.deepEqual(v.body.ready.map((r) => r.id), ["b", "a", "d"]);
  assert.deepEqual(v.body.waiting.map((r) => r.id), ["c"]);
  assert.equal(v.unlocks.get("a"), 1, "a unlocks c");
});

test("tasks of passed events sit apart, and who chips count the rows", () => {
  const rows = [row("a", "A", { assignee: "Sam" }), row("b", "B", { status: "expired" }), row("c", "C", { assignee: "claude" }), row("d", "D")];
  const v = derive(data({ rows }));
  assert.deepEqual(v.expired.map((r) => r.id), ["b"]);
  assert.deepEqual(v.body.ready.map((r) => r.id).sort(), ["a", "c", "d"]);
  assert.deepEqual(v.whoChips, [["", "Everyone", 4], ["sam", "Sam", 1], ["claude", "Claude", 1], ["none", "Unassigned", 2]]);
  const mine = derive(data({ rows }), spec({ todoWho: "sam" }));
  assert.deepEqual(mine.body.ready.map((r) => r.id), ["a"]);
});

test("plan view groups by step; done and empty views say so", () => {
  const rows = [row("a", "First"), row("b", "Second", { blocked_by: [{ id: "a", name: "First" }] })];
  const graph = { nodes: rows.map((r) => ({ id: r.id, name: r.name, status: "open" })), edges: [{ from: "b", to: "a" }] };
  const plan = derive(data({ rows, graph }), spec({ todoView: "plan" }));
  assert.deepEqual(plan.body.steps.map((s) => [s.n, s.rows.map((r) => r.id)]), [[0, ["a"]], [1, ["b"]]]);
  assert.equal(derive(data(), spec({ todoView: "done" })).body.text, "Nothing finished yet.");
  assert.equal(derive(data(), spec({ kind: "project" })).body.text, "No projects yet. Add one, then pick it in a to-do's editor.");
});

test("a project page keeps only its own to-dos, and the Projects list counts open to-dos with sub-projects rolled up", () => {
  const scope = { id: "project:a", name: "A", kind: "project", detail: "", meta: {}, mentions: {} };
  const rows = [row("t1", "Mine", { project: { id: "project:a", name: "A", kind: "page" } }), row("t2", "Other", { project: { id: "project:b", name: "B", kind: "page" } })];
  const v = derive(data({ rows, scope, tree: { ancestors: [], children: [] } }), spec({ projectId: "project:a" }));
  assert.deepEqual(v.rows.map((r) => r.id), ["t1"]);
  const projects = [row("project:a", "A", { kind: "project" }), row("project:c", "C", { kind: "project", project: { id: "project:a", name: "A", kind: "page" } })];
  const openTodos = [row("t1", "x", { project: { id: "project:c", name: "C", kind: "page" } })];
  const list = derive(data({ rows: projects, openTodos }), spec({ kind: "project" }));
  assert.equal(list.body.type, "projects");
  assert.deepEqual(list.body.nodes.map((n) => [n.name, n.open]), [["A", 1]]);
});

// -- render ---------------------------------------------------------------------------------

test("render escapes names, lights the right kind and shows the plan bar from the limits", () => {
  const rows = [row("a", "<script>x</script> & more")];
  const limits = { plan: "personal", state: "active", write_cap_month: 5000, writes_left: 4000, writes_reset: "2026-12-01", allowed_kinds: ["all"], kind_caps: {}, kind_counts: {} };
  const html = nv.renderNotes(derive(data({ rows, limits })), spec(), { noteKinds: NOTE_KINDS });
  assert.ok(!html.includes("<script>"), "markup in a name is escaped");
  assert.match(html, /&lt;script&gt;x&lt;\/script&gt; &amp; more/);
  assert.match(html, /<button type="button" class="seg-btn active" data-notes-kind="todo">To-dos<\/button>/);
  assert.match(html, /Personal plan/);
  assert.match(html, /4,000 of 5,000 writes left/);
  assert.match(html, /Ready to start <span class="count">1<\/span>/);
});

test("render is the same for the same data (so a refresh can tell nothing changed)", () => {
  const d = data({ rows: [row("a", "A"), row("b", "B", { due: "2026-12-01" })] });
  const a = nv.renderNotes(derive(d), spec(), { noteKinds: NOTE_KINDS });
  const b = nv.renderNotes(derive(structuredClone(d)), spec(), { noteKinds: NOTE_KINDS });
  assert.equal(a, b);
  assert.notEqual(a, nv.renderNotes(derive(data({ rows: [row("a", "A")] })), spec(), { noteKinds: NOTE_KINDS }));
});

test("the Notes tab shows its kind chips; a project page does not show the kind switch", () => {
  const notes = nv.renderNotes(derive(data(), spec({ kind: "memory" })), spec({ kind: "memory" }), { noteKinds: NOTE_KINDS });
  assert.match(notes, /class="chip quiet active" data-notes-kind="memory"/);
  assert.match(notes, /data-notes-kind="note">Notes<\/button>/);
  const scope = { id: "project:a", name: "A", kind: "project", detail: "", meta: {}, mentions: {} };
  const s = spec({ projectId: "project:a", todoView: "tree" });
  const page = nv.renderNotes(derive(data({ scope, tree: { ancestors: [], children: [] } }), s), s, { noteKinds: NOTE_KINDS });
  assert.doesNotMatch(page, /task-kinds/);
  assert.match(page, /data-project-back/);
});

// -- load -----------------------------------------------------------------------------------

const apiOf = (over = {}) => ({
  notes: async () => [row("a", "A")], todoGraph: async () => ({ nodes: [], edges: [] }), limits: async () => ({ plan: "personal" }),
  entity: async (id) => ({ id, name: id, kind: "project", detail: "", meta: {}, mentions: {} }), tree: async () => ({ ancestors: [], children: [] }), ...over,
});

test("a hung graph, plan lookup or tree never holds the list back", async () => {
  nv.setSoftTimeouts(40);
  const t0 = Date.now();
  const d = await nv.loadNotesData(apiOf({ todoGraph: never, limits: never }), spec());
  assert.equal(d.rows.length, 1);
  assert.equal(d.graph, null);
  assert.ok(Date.now() - t0 < 400, "answered after the best-effort timeout, not after the hung request");
  const p = await nv.loadNotesData(apiOf({ tree: never }), spec({ projectId: "project:a" }));
  assert.equal(p.tree, null);
  assert.equal(p.scope.id, "project:a");
});

test("the list itself failing is an error for the caller (to show Retry), not an empty page", async () => {
  await assert.rejects(nv.loadNotesData(apiOf({ notes: async () => { throw new Error("boom"); } }), spec()), /boom/);
});

test("a project that no longer exists (404) sends the page back; any other failure is an error, not 'gone'", async () => {
  const s = spec({ projectId: "project:a" });
  const gone = await nv.loadNotesData(apiOf({ entity: async () => { throw new nv.ApiError(404, ["Not found"]); } }), s);
  assert.equal(gone.gone, true);
  await assert.rejects(nv.loadNotesData(apiOf({ entity: async () => { throw new nv.ApiError(500, ["down"]); } }), s));
});

test("a plan lookup that answers after the page went out is reported once, and not when it was on time", async () => {
  nv.setSoftTimeouts(30);
  let late = 0;
  await nv.loadNotesData(apiOf({ limits: async () => { await sleep(120); return { plan: "team" }; } }), spec(), () => late++);
  await sleep(200);
  assert.equal(late, 1);
  late = 0;
  await nv.loadNotesData(apiOf({ limits: async () => ({ plan: "team" }) }), spec(), () => late++);
  await sleep(50);
  assert.equal(late, 0);
});

// -- claims -----------------------------------------------------------------------------------

test("an in-progress to-do sits in its own group, not among the ready ones, and still holds up what waits on it", () => {
  const rows = [
    row("a", "Taken", { status: "in_progress", claimed: { by: "claude-1", at: "2026-11-28T08:00:00Z" } }),
    row("b", "Free"),
    row("c", "Waits", { blocked_by: [{ id: "a", name: "Taken" }] }),
  ];
  const graph = { nodes: [{ id: "a", name: "Taken", status: "in_progress" }, { id: "b", name: "Free", status: "open" }, { id: "c", name: "Waits", status: "open" }], edges: [{ from: "c", to: "a" }] };
  const v = derive(data({ rows, graph }));
  assert.deepEqual(v.body.taken.map((r) => r.id), ["a"]);
  assert.deepEqual(v.body.ready.map((r) => r.id), ["b"]);
  assert.deepEqual(v.body.waiting.map((r) => r.id), ["c"]);
  assert.equal(v.unlocks.get("a"), 1, "taken work still unlocks what waits on it");
  const html = nv.renderNotes(v, spec(), { noteKinds: NOTE_KINDS });
  assert.match(html, /In progress <span class="count">1/);
  assert.match(html, /claude-1/);
  assert.match(html, /data-release="a"/);
});

test("a claim nobody renewed is flagged stale, with how long it has been quiet", () => {
  const now = Date.parse("2026-11-28T20:00:00Z");
  const live = nv.claimHtml({ by: "claude-1", at: "2026-11-28T18:00:00Z", stale: false }, "t", now);
  assert.match(live, /claude-1 · 2 h/);
  assert.doesNotMatch(live, /claim-tag stale|probably stopped/);
  const dead = nv.claimHtml({ by: "claude-2", at: "2026-11-28T08:00:00Z", seen: "2026-11-28T09:00:00Z", stale: true }, "t", now);
  assert.match(dead, /claim-tag stale/);
  assert.match(dead, /No sign of life for 11 h/);
  assert.match(dead, /data-stale="1"/);
});
