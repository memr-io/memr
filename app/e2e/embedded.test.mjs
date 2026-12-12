// A host page that brings its own data client (globalThis.__memrHost, as memr.io does) is used instead of memrd's /api.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { start } from "./helpers.mjs";

let h;
// No /api at all: every call must go to the embedded client.
before(async () => { h = await start("dist", {}); });
after(async () => { await h?.close(); });

/** Runs in the page before the app: a stand-in client where every method answers empty, except the to-do list. */
function host() {
  const calls = [];
  window.__embeddedCalls = calls;
  const todo = { id: "todo:from-host", kind: "todo", name: "From the embedded host", status: "open", detail: "", updated: "2026-12-12T10:00:00Z", blocked_by: [], subkind: null, project: null };
  const api = new Proxy({}, {
    get: (_t, name) => {
      if (name === "then") return undefined;
      return async (...args) => {
        calls.push(String(name));
        if (name === "notes") return args[0] === "todo" ? [todo] : [];
        if (name === "todoGraph") return { nodes: [], edges: [] };
        if (name === "lanes") return [];
        return [];
      };
    },
  });
  window.__memrHost = async () => ({ api, caps: { mode: "cloud", undo: true }, ext: {}, canPrivate: true });
}

test("the app uses a client the host page brings, not /api", async () => {
  const page = await h.open("/todos", { init: host });
  const requests = [];
  page.on("request", (r) => { if (new URL(r.url()).pathname.startsWith("/api/")) requests.push(r.url()); });
  await page.getByRole("link", { name: "From the embedded host" }).first().waitFor({ timeout: 15_000 });
  assert.ok((await page.evaluate(() => window.__embeddedCalls)).includes("notes"));
  assert.deepEqual(requests, [], "nothing asks memrd's /api");
  assert.deepEqual(page.errors, []);
  await page.close();
});

/** The stand-in host, with namespaces to switch between (kept in sessionStorage, so a reload sees the choice). */
function hostWithNamespaces() {
  const read = () => JSON.parse(sessionStorage.getItem("ns") ?? '{"active":"n1","list":[["n1","Personal"],["n2","Family"]]}');
  const write = (s) => sessionStorage.setItem("ns", JSON.stringify(s));
  const api = new Proxy({}, { get: (_t, name) => name === "then" ? undefined : async () => (name === "todoGraph" ? { nodes: [], edges: [] } : []) });
  window.__memrHost = async () => ({
    api, caps: { mode: "cloud" },
    ext: {
      namespaces: {
        list: async () => read().list.map(([id, name]) => ({ id, name, active: id === read().active })),
        choose: async (id) => write({ ...read(), active: id }),
        allowance: async () => ({ canAdd: true, note: "2 of 3" }),
        create: async (name) => { const s = read(); const id = `n${s.list.length + 1}`; write({ active: id, list: [...s.list, [id, name]] }); },
      },
    },
  });
}

test("the namespace switcher shows the namespaces, switches, and adds one", async () => {
  const page = await h.open("/todos", { init: hostWithNamespaces });
  const pick = page.getByLabel("Namespace", { exact: true });
  await pick.waitFor({ timeout: 15_000 });
  assert.equal(await pick.evaluate((s) => s.selectedOptions[0].textContent), "Personal");
  await pick.selectOption({ label: "Family" });
  await page.waitForFunction(() => document.querySelector('select[aria-label="Namespace"]')?.selectedOptions[0]?.textContent === "Family", null, { timeout: 10_000 });
  await page.getByLabel("Namespace", { exact: true }).selectOption({ label: "Add a namespace…" });
  await page.getByLabel("New namespace name").fill("Work");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.waitForFunction(() => document.querySelector('select[aria-label="Namespace"]')?.selectedOptions[0]?.textContent === "Work", null, { timeout: 10_000 });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("with one namespace and no room for another, there is no switcher", async () => {
  const page = await h.open("/todos", { init: () => {
    const api = new Proxy({}, { get: (_t, name) => name === "then" ? undefined : async () => (name === "todoGraph" ? { nodes: [], edges: [] } : []) });
    window.__memrHost = async () => ({ api, caps: { mode: "cloud" }, ext: { namespaces: { list: async () => [{ id: "n1", name: "Personal", active: true }], choose: async () => {}, allowance: async () => ({ canAdd: false }) } } });
  } });
  await page.getByRole("heading", { name: "To-dos" }).first().waitFor({ timeout: 15_000 });
  await page.waitForTimeout(500);
  assert.equal(await page.getByLabel("Namespace", { exact: true }).count(), 0);
  await page.close();
});

test("Settings links to settings the host keeps elsewhere", async () => {
  const page = await h.open("/settings", { init: () => {
    const api = new Proxy({}, { get: (_t, name) => name === "then" ? undefined : async () => [] });
    window.__memrHost = async () => ({ api, caps: { mode: "cloud" }, ext: { moreSettings: { text: "Account and billing are in the classic app.", href: "/app/classic/?settings=plan" } } });
  } });
  await page.getByText("Account and billing are in the classic app.").waitFor({ timeout: 15_000 });
  assert.equal(await page.getByRole("link", { name: "Open them" }).getAttribute("href"), "/app/classic/?settings=plan");
  await page.close();
});
