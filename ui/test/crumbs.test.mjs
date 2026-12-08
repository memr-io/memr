import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({ stdin: { contents: 'export * from "./src/crumbs.ts"; export * from "./src/notes-view.ts"; export { configureHost } from "./src/host.ts";', resolveDir: process.cwd() }, bundle: true, format: "esm", write: false, platform: "node", define: { __HOSTED__: "true" } });
const m = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));
m.configureHost({ api: {}, caps: { mode: "cloud", pictures: false } });
const items = (html) => [...html.matchAll(/<li( class="([^"]*)")?>/g)].map((x) => x[2] ?? "");
const names = (html) => [...html.matchAll(/<button[^>]*class="crumb"[^>]*>([^<]*)<\/button>/g)].map((x) => x[1]);

test("a trail lists the pages above, outermost first, each opening its page; no trail when there is nothing above", () => {
  assert.equal(m.crumbsHtml([]), "");
  const html = m.crumbsHtml([{ name: "Projects", attr: "data-project-back" }, { id: "project:a", name: "A <b>" }, { id: "event:e", name: "Trip", kind: "event" }]);
  assert.match(html, /^<nav class="crumbs" aria-label="Where this is"><ol>/);
  assert.deepEqual(names(html), ["Projects", "A &lt;b&gt;", "Trip"]);
  assert.match(html, /data-project-back/);
  assert.match(html, /data-entity="project:a"/);
  assert.match(html, /data-event="event:e"/);
  assert.doesNotMatch(html, /crumb-more|folded/);
});

test("a long trail keeps its first and last two steps and folds the middle behind a button", () => {
  const trail = ["A", "B", "C", "D", "E", "F"].map((n) => ({ id: `project:${n}`, name: n }));
  const html = m.crumbsHtml(trail);
  assert.match(html, /class="crumbs folded"/);
  assert.deepEqual(items(html), ["", "crumb-more", "crumb-folded", "crumb-folded", "crumb-folded", "", ""]);
  assert.match(html, /data-crumbs-unfold aria-label="Show 3 more"/);
  assert.equal([...html.matchAll(/data-entity=/g)].length, 6, "every step is in the page, so unfolding needs no reload");
  assert.doesNotMatch(m.crumbsHtml(trail.slice(0, m.CRUMBS_SHOWN)), /folded/);
});

const node = (id, kind, name, children = [], extra = {}) => ({ id, kind, name, status: kind === "todo" ? "open" : null, due: null, assignee: null, subkind: null, children, ...extra });
const projectPage = (children) => {
  const scope = { id: "project:root", name: "Root", kind: "project", detail: "", meta: {}, mentions: {} };
  const spec = { place: "pages", todoView: "tree", todoWho: "", treeShowDone: false, pageId: scope.id, tasksMode: true, hosted: true };
  const data = { rows: [], graph: null, limits: null, openTodos: [], scope, gone: false, tree: { ancestors: [{ id: "project:top", kind: "project", name: "Top" }], children }, roleText: new Map() };
  return m.renderNotes(m.deriveNotes(data, spec, "2026-12-07"), spec);
};

test("a page: the trail starts at Pages and leaves out the page itself, whose title follows", () => {
  const page = projectPage([]);
  assert.deepEqual(names(page), ["Pages", "Top"]);
  assert.match(page, /<h2 class="page-title">Root<\/h2>/);
});

test("Inside view: pages get a rolled-up open count and a kind label, a folded branch stays folded when drawn again", () => {
  const tree = [node("project:p", "project", "Sub", [node("todo:a", "todo", "A"), node("project:q", "project", "Deeper", [node("todo:b", "todo", "B")])])];
  let page = projectPage(tree);
  assert.match(page, /data-tree-id="project:p"><div class="tree-line is-page">/);
  assert.match(page, />Sub<\/button>\s*<span class="tree-count" title="2 open to-dos[^"]*">2</, "a project needs no label");
  assert.match(page, />Deeper<\/button>\s*<span class="tree-count"/);
  assert.match(page, /data-tree-toggle="project:p"[^>]*aria-expanded="true"/);
  assert.match(page, /data-tree-all="collapse" data-ids="project:p project:q"/);
  m.foldedPages.add("project:p");
  try {
    page = projectPage(tree);
    assert.match(page, /class="tree-item collapsed" data-tree-id="project:p"/);
    assert.match(page, /data-tree-toggle="project:p"[^>]*aria-expanded="false"[^>]*aria-label="Expand Sub"/);
  } finally { m.foldedPages.clear(); }
});

test("the panel outline shows everything inside a page, done to-dos included, without checkboxes", () => {
  const html = m.insideTreeHtml([node("todo:a", "todo", "A", [node("todo:b", "todo", "B", [], { status: "done" })])]);
  assert.match(html, /^<ul class="tree tree-root tree-compact">/);
  assert.doesNotMatch(html, /type="checkbox"/);
  assert.match(html, /class="todo-dot done"/);
  assert.match(html, /<span class="sr-only">done to-do: <\/span>B/);
});

test("the outline of all pages nests and folds like the Inside view, labels kinds other than project, and offers Collapse all only when something nests", () => {
  const row = (id, name, project = null, kind = "project") => ({ id, kind, name, snippet: `${name} write-up`, status: null, due: null, assignee: null, tags: null, meta: {}, blocked_by: [], project, updated: "" });
  const spec = { place: "pages", todoView: "open", todoWho: "", treeShowDone: false, pageId: null, tasksMode: true, hosted: true };
  const draw = (rows) => m.renderNotes(m.deriveNotes({ rows, graph: null, limits: null, openTodos: [], scope: null, gone: false, tree: null, roleText: new Map() }, spec, "2026-12-07"), spec);
  const nested = draw([row("project:a", "A"), row("memory:b", "B", { id: "project:a", name: "A", kind: "project" }, "memory")]);
  assert.match(nested, /<ul class="tree page-list tree-root"><li class="tree-item page-row" data-tree-id="project:a">/);
  assert.match(nested, /data-tree-toggle="project:a"/);
  assert.match(nested, />B<\/button><span class="kind-tag">memory<\/span>/);
  assert.match(nested, /<div class="tree-sub">B write-up<\/div>/);
  assert.match(nested, /data-tree-all="collapse" data-ids="project:a"/);
  const flat = draw([row("project:a", "A")]);
  assert.doesNotMatch(flat, /data-tree-all|data-tree-toggle|kind-tag/);
});

test("the sidebar: My to-dos and All pages, the open page lit, and only the branches in `open` unfolded", () => {
  const n = (id, name, children = [], open = 0) => ({ id, name, snippet: "", kind: "project", direct: open, open, children });
  const nodes = [n("a", "A", [n("b", "B", [n("c", "C")])]), n("d", "D", [n("e", "E")], 2)];
  const html = m.sidebarHtml(nodes, { place: "pages", pageId: "b", open: new Set(m.sidePathTo(nodes, "b")), todos: 5 });
  assert.match(html, /data-place="todos"[^>]*>.*My to-dos<span class="side-count">5</);
  assert.match(html, /data-entity="b" aria-current="page"/);
  assert.match(html, /data-entity="c"/, "the open page's own branch shows");
  assert.doesNotMatch(html, /data-entity="e"/, "D stays folded");
  assert.match(html, /data-side-toggle="d" aria-expanded="false"/);
  assert.match(m.sidebarHtml(nodes, { place: "pages", pageId: null, open: new Set(["d"]), todos: 0 }), /data-entity="e"/);
  // Folding the branch that holds the page in view is allowed: A folded hides B, though B is open.
  const folded = m.sidebarHtml(nodes, { place: "pages", pageId: "b", open: new Set(["b"]), todos: 0 });
  assert.match(folded, /<li class="tree-item collapsed" data-side-id="a">/);
  assert.match(folded, /data-side-toggle="a" aria-expanded="false" aria-label="Expand A"/);
  assert.doesNotMatch(folded, /data-entity="b"/);
});

test("sidePathTo: the pages above a page, plus the page when something is under it", () => {
  const n = (id, children = []) => ({ id, name: id, snippet: "", kind: "project", direct: 0, open: 0, children });
  const nodes = [n("a", [n("b", [n("c")])]), n("d")];
  assert.deepEqual(m.sidePathTo(nodes, "c"), ["a", "b"]);
  assert.deepEqual(m.sidePathTo(nodes, "b"), ["a", "b"]);
  assert.deepEqual(m.sidePathTo(nodes, "d"), []);
  assert.deepEqual(m.sidePathTo(nodes, "missing"), []);
});
