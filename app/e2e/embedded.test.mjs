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
  const page = await h.open("/next/todos", { init: host });
  const requests = [];
  page.on("request", (r) => { if (new URL(r.url()).pathname.startsWith("/api/")) requests.push(r.url()); });
  await page.getByRole("link", { name: "From the embedded host" }).first().waitFor({ timeout: 15_000 });
  assert.ok((await page.evaluate(() => window.__embeddedCalls)).includes("notes"));
  assert.deepEqual(requests, [], "nothing asks memrd's /api");
  assert.deepEqual(page.errors, []);
  await page.close();
});
