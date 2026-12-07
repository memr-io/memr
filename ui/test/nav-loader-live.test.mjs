import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const load = async (file) => {
  const { outputFiles } = await build({ entryPoints: [file], bundle: true, format: "esm", write: false });
  return import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));
};
const nav = await load("src/nav.ts");
const { Loader } = await load("src/loader.ts");
const { createLive } = await load("src/live.ts");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const deferred = () => { let resolve, reject; const p = new Promise((a, b) => { resolve = a; reject = b; }); return { p, resolve, reject }; };

// -- nav ----------------------------------------------------------------------------------

test("mode comes from ?timeline, else the remembered choice, else Pages", () => {
  assert.deepEqual(nav.readMode("?timeline=1", null), { mode: "timeline", remember: "1" });
  assert.deepEqual(nav.readMode("?timeline=0", "1"), { mode: "tasks", remember: "0" });
  assert.deepEqual(nav.readMode("", "1"), { mode: "timeline", remember: null });
  assert.deepEqual(nav.readMode("?x=1", null), { mode: "tasks", remember: null });
  assert.equal(nav.placeFromTab("projects"), "pages", "old Projects and Notes links land on the pages");
  assert.equal(nav.placeFromTab("notes"), "pages");
  assert.equal(nav.placeFromTab(null), "todos");
});

test("the To-dos and Pages tabs go to the top of their place and leave any page, sheet or other mode", () => {
  const start = nav.merge(nav.initialNav(), { mode: "timeline", sheet: "more", pageId: "project:a" });
  const todos = nav.merge(start, nav.tabPatch("todos"));
  assert.deepEqual([todos.mode, todos.place, todos.pageId, todos.sheet], ["tasks", "todos", null, null]);
  const pages = nav.merge(start, nav.tabPatch("pages"));
  assert.deepEqual([pages.place, pages.pageId], ["pages", null]);
});

test("an open page is one of the pages; Inside belongs to a page", () => {
  const page = nav.merge(nav.initialNav(), { pageId: "memory:a", todoView: "tree" });
  assert.equal(page.place, "pages");
  assert.equal(nav.activeTab(page), "pages", "a page keeps Pages lit");
  const away = nav.merge(page, { place: "todos", pageId: null });
  assert.equal(away.todoView, "open", "Inside belongs to a page");
  assert.equal(nav.merge(nav.initialNav(), { todoView: "tree" }).todoView, "open");
  assert.ok(nav.isPageKind("memory") && nav.isPageKind("project") && !nav.isPageKind("todo") && !nav.isPageKind("person"));
});

test("exactly one tab is lit, from the state alone", () => {
  const n = nav.initialNav();
  assert.equal(nav.activeTab(n), "todos");
  assert.equal(nav.activeTab({ ...n, place: "pages" }), "pages");
  assert.equal(nav.activeTab({ ...n, section: "events" }), "feed");
  assert.equal(nav.activeTab({ ...n, mode: "timeline", tlView: "graph" }), "feed", "Graph is inside Timeline");
  assert.equal(nav.activeTab({ ...n, sheet: "filters" }), "filters");
});

test("the view key changes only when the data shown changes", () => {
  const n = nav.initialNav();
  const k = (x, wide = false) => nav.viewKey(x, wide);
  assert.equal(k(n), k({ ...n, sheet: "more" }));
  assert.notEqual(k(n), k({ ...n, place: "pages" }));
  assert.equal(k({ ...n, place: "pages" }), k({ ...n, place: "pages", todoWho: "sam" }), "the outline has no filters");
  assert.notEqual(k(n), k({ ...n, todoWho: "sam" }));
  assert.notEqual(k({ ...n, mode: "timeline", tlView: "feed" }, true), k({ ...n, mode: "timeline", tlView: "graph" }, true), "the List | Graph switch works on a wide screen too");
  assert.equal(nav.mainView({ ...n, mode: "timeline", tlView: "feed" }, false), "feed");
  assert.equal(nav.mainView({ ...n, mode: "timeline", tlView: "feed" }, true), "feed");
  assert.equal(nav.mainView({ ...n, mode: "timeline", tlView: "graph" }, true), "graph");
  assert.equal(nav.mainView({ ...n, section: "events" }, true), "feed");
});

test("the hash mirrors the open panel, else the open page", () => {
  assert.equal(nav.hashFor({ pageId: null }, null), "");
  assert.equal(nav.hashFor({ pageId: "project:a b" }, null), "entity=project%3Aa%20b");
  assert.equal(nav.hashFor({ pageId: "project:a" }, { kind: "event", id: "ev:1" }), "event=ev%3A1");
  assert.deepEqual(nav.parseHash("#entity=todo%3Ax"), { kind: "entity", id: "todo:x" });
  assert.equal(nav.parseHash("#other"), null);
});

// -- loader --------------------------------------------------------------------------------

const retryOf = new WeakMap();
const run = (loader, fetcher, extra = {}) => {
  const log = [];
  const p = loader.run(fetcher, { loading: () => log.push("loading"), ok: (d) => log.push(`ok:${d}`), fail: (e, retry) => { log.push(`fail:${e.message}`); retryOf.set(log, retry); }, ...extra });
  return { p, log };
};

test("only the newest load draws, even when an older one answers last", async () => {
  const l = new Loader(() => 1000);
  const a = deferred(), b = deferred();
  const first = run(l, () => a.p), second = run(l, () => b.p);
  b.resolve("B"); a.resolve("A");
  assert.equal(await second.p, "ok");
  assert.equal(await first.p, "stale");
  assert.deepEqual(first.log, ["loading"], "the superseded load draws nothing");
  assert.deepEqual(second.log, ["loading", "ok:B"]);
});

test("a hung load becomes an error with a Retry that runs it again", async () => {
  const l = new Loader(() => 30);
  let n = 0;
  const r = run(l, () => (++n === 1 ? new Promise(() => {}) : Promise.resolve("fine")), { what: "The list" });
  assert.equal(await r.p, "failed");
  assert.match(r.log[1], /fail:The list took too long/);
  retryOf.get(r.log)();
  await sleep(10);
  assert.deepEqual(r.log.slice(2), ["loading", "ok:fine"]);
  assert.equal(l.busy, false);
});

test("a failed load reports the error and is not busy afterwards", async () => {
  const l = new Loader(() => 1000);
  const r = run(l, () => Promise.reject(new Error("boom")));
  assert.equal(await r.p, "failed");
  assert.deepEqual(r.log, ["loading", "fail:boom"]);
  assert.equal(l.busy, false);
});

test("a quiet refresh shows no loading and no error, and does not run over the person's own load", async () => {
  const l = new Loader(() => 1000);
  const user = deferred();
  const u = run(l, () => user.p);
  assert.equal(l.busy, true);
  const q = run(l, () => Promise.resolve("Q"), { quiet: true });
  assert.equal(await q.p, "skipped");
  assert.deepEqual(q.log, []);
  user.resolve("U");
  await u.p;
  const bad = run(l, () => Promise.reject(new Error("net")), { quiet: true });
  assert.equal(await bad.p, "failed");
  assert.deepEqual(bad.log, [], "a failed refresh leaves the screen as it was");
  const good = run(l, () => Promise.resolve("Q2"), { quiet: true });
  await good.p;
  assert.deepEqual(good.log, ["ok:Q2"]);
});

test("a load the person starts supersedes a quiet one in flight", async () => {
  const l = new Loader(() => 1000);
  const slow = deferred();
  const q = run(l, () => slow.p, { quiet: true });
  const u = run(l, () => Promise.resolve("U"));
  assert.equal(await u.p, "ok");
  slow.resolve("late quiet");
  assert.equal(await q.p, "stale");
  assert.deepEqual(q.log, []);
});

test("onIdle fires when the person's load finishes, so a deferred refresh can run", async () => {
  const l = new Loader(() => 1000);
  let idle = 0;
  l.onIdle(() => idle++);
  const d = deferred();
  const r = run(l, () => d.p);
  assert.equal(idle, 0);
  d.resolve(1);
  await r.p;
  assert.equal(idle, 1);
  l.cancel();
  assert.equal(idle, 1, "cancel with nothing in flight is not an idle edge");
});

// -- live ---------------------------------------------------------------------------------

test("a burst of changes is one refresh", async () => {
  let runs = 0;
  const live = createLive({ run: async () => { runs++; }, canRun: () => true, debounceMs: 15 });
  for (let i = 0; i < 6; i++) live.notify();
  await sleep(60);
  assert.equal(runs, 1);
});

test("a refresh waits while blocked and runs once when it settles; none overlap", async () => {
  let blocked = true, runs = 0, active = 0, maxActive = 0;
  const gate = deferred();
  const live = createLive({
    run: async () => { runs++; active++; maxActive = Math.max(maxActive, active); await gate.p; active--; },
    canRun: () => !blocked, debounceMs: 10,
  });
  live.notify();
  await sleep(40);
  assert.equal(runs, 0, "deferred while a navigation is loading");
  assert.equal(live.pending, true);
  blocked = false;
  live.settled();
  await sleep(30);
  assert.equal(runs, 1);
  live.notify();           // arrives while the first is still running
  await sleep(30);
  assert.equal(runs, 1, "never overlaps");
  gate.resolve();
  await sleep(60);
  assert.equal(runs, 2);
  assert.equal(maxActive, 1);
});

test("a failed refresh stays pending for the next trigger", async () => {
  let n = 0;
  const live = createLive({ run: async () => { if (++n < 3) throw new Error("offline"); }, canRun: () => true, debounceMs: 10, retryMs: 40 });
  live.notify();
  await sleep(30);
  assert.equal(n, 1);
  assert.equal(live.pending, true);
  await sleep(50);
  assert.equal(n, 2, "retried after the delay, not in a tight loop");
  await sleep(150);
  assert.equal(n, 3, "backed off, then succeeded");
  assert.equal(live.pending, false);
});
