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

test("on a phone the space shown is in the bar, and a tap opens the spaces to switch", async () => {
  const page = await h.open("/todos", { init: hostWithNamespaces, viewport: { width: 375, height: 800 } });
  await page.getByRole("button", { name: "Space: Personal" }).click({ timeout: 15_000 });
  await page.getByRole("button", { name: "Family" }).click();
  await page.getByRole("button", { name: "Space: Family" }).waitFor({ timeout: 15_000 });
  assert.match(page.url(), /\/todos$/, "back at the to-dos, not on the sheet again");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "nothing wider than the screen");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the space switcher shows the spaces, switches, and adds one", async () => {
  const page = await h.open("/todos", { init: hostWithNamespaces });
  const pick = page.getByLabel("Space", { exact: true });
  await pick.waitFor({ timeout: 15_000 });
  assert.equal(await pick.evaluate((s) => s.selectedOptions[0].textContent), "Personal");
  // it is styled like the rest of the header, not the h1's 32px serif it would inherit
  assert.equal(await pick.evaluate((s) => getComputedStyle(s).fontSize), "13px");
  await pick.selectOption({ label: "Family" });
  await page.waitForFunction(() => document.querySelector('select[aria-label="Space"]')?.selectedOptions[0]?.textContent === "Family", null, { timeout: 10_000 });
  await page.getByLabel("Space", { exact: true }).selectOption({ label: "Add a space…" });
  await page.getByLabel("New space name").fill("Work");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.waitForFunction(() => document.querySelector('select[aria-label="Space"]')?.selectedOptions[0]?.textContent === "Work", null, { timeout: 10_000 });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("with one space and no room for another, there is no switcher", async () => {
  const page = await h.open("/todos", { init: () => {
    const api = new Proxy({}, { get: (_t, name) => name === "then" ? undefined : async () => (name === "todoGraph" ? { nodes: [], edges: [] } : []) });
    window.__memrHost = async () => ({ api, caps: { mode: "cloud" }, ext: { namespaces: { list: async () => [{ id: "n1", name: "Personal", active: true }], choose: async () => {}, allowance: async () => ({ canAdd: false }) } } });
  } });
  await page.getByRole("heading", { name: "To-dos" }).first().waitFor({ timeout: 15_000 });
  await page.waitForTimeout(500);
  assert.equal(await page.getByLabel("Space", { exact: true }).count(), 0);
  await page.close();
});

/** The stand-in host, with a link of its own for the navigation (memr.io: its blog). */
function hostWithLinks() {
  const api = new Proxy({}, { get: (_t, name) => name === "then" ? undefined : async () => (name === "todoGraph" ? { nodes: [], edges: [] } : []) });
  window.__memrHost = async () => ({ api, caps: { mode: "cloud" }, ext: { links: [{ label: "Blog", href: "https://example.com/blog" }] } });
}

test("a deployment's own links (ext.links) show beside the views on a wide screen, and in Settings on a phone", async () => {
  const wide = await h.open("/todos", { init: hostWithLinks });
  const link = wide.getByRole("navigation", { name: "Views" }).getByRole("link", { name: "Blog" });
  await link.waitFor({ timeout: 15_000 });
  assert.equal(await link.getAttribute("href"), "https://example.com/blog");
  assert.deepEqual(wide.errors, []);
  await wide.close();
  const page = await h.open("/settings", { init: () => { window.open = (to) => { window.opened = to; return null; }; }, viewport: { width: 390, height: 844 } });
  await page.addInitScript(hostWithLinks);
  await page.reload();
  await page.getByRole("link", { name: "Blog" }).click({ timeout: 15_000 });
  assert.match(await page.evaluate(() => String(window.opened)), /^https:\/\/example.com\/blog/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the tab title follows the screen in view, with the space and the host's name", async () => {
  const init = () => {
    const api = new Proxy({}, { get: (_t, name) => name === "then" ? undefined : async () => (name === "todoGraph" ? { nodes: [], edges: [] } : []) });
    const namespaces = { list: async () => [{ id: "a", name: "Private", active: false }, { id: "b", name: "Home", active: true }], choose: async () => {} };
    window.__memrHost = async () => ({ api, caps: { mode: "cloud", name: "memr.io" }, ext: { namespaces }, canPrivate: true });
  };
  const page = await h.open("/todos", { init });
  await page.waitForFunction(() => document.title === "To-dos · Home · memr.io", null, { timeout: 15_000 });
  await page.getByRole("tab", { name: "Notes" }).or(page.getByRole("link", { name: "Notes", exact: true })).first().click();
  await page.waitForFunction(() => document.title === "Notes · Home · memr.io", null, { timeout: 15_000 });
  assert.deepEqual(page.errors, []);
  await page.close();
});
