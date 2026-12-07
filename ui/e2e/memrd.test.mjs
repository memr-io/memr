// The real app against a real memrd (no sign-in mode) on a real database: what the fixture-backed tests cannot say, that the Rust /api answers
// the way the app expects. Needs a database and the memrd binary, so it is skipped unless both are named:
//   MEMR_TEST_PG       admin connection string (as db/test.sh sets it), used once for `memrd init`
//   MEMR_TEST_PG_APP   the service's own role, used to serve
//   MEMRD_BIN          path to memrd (default ../target/debug/memrd)
// db/test.sh runs this after the Rust tests. Data it adds is prefixed "E2E <random>" and left behind (the database is a throwaway).
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import crypto from "node:crypto";
import http from "node:http";
import { chromium } from "playwright-core";
import { chromePath, DESKTOP, PHONE } from "./helpers.mjs";

const ADMIN = process.env.MEMR_TEST_PG, APP = process.env.MEMR_TEST_PG_APP;
const BIN = process.env.MEMRD_BIN ?? new URL("../../target/debug/memrd", import.meta.url).pathname;
const skip = !ADMIN || !APP || !existsSync(BIN) ? "needs MEMR_TEST_PG, MEMR_TEST_PG_APP and a built memrd" : false;


// A stand-in for memr.io's activation endpoints: it approves any code at once and signs a license (for the key it was
// given) with a test issuer key, which the service is told to trust through MEMR_ISSUER_KEY.
const ISSUER = (() => {
  const seed = Buffer.alloc(32, 7);
  const key = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" });
  return { key, pub: crypto.createPublicKey(key).export({ format: "jwk" }).x };
})();
const license = (installKey) => {
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: "acct", install: "11111111-1111-1111-1111-111111111111", key: installKey, plan: "personal", users: 1, namespaces: 1, tunnel: false, iat: now, exp: now + 7 * 86400 };
  const body = "v1." + Buffer.from(JSON.stringify(claims)).toString("base64url");
  return body + "." + crypto.sign(null, Buffer.from(body), ISSUER.key).toString("base64url");
};
function startMemrIoStub() {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
      const j = b ? JSON.parse(b) : {}; seen.push(req.url);
      const out = req.url === "/api/installs/start"
        ? { device_code: "dc", user_code: "ABCD-1234", verification_url: "https://memr.io/activate?code=ABCD-1234", interval: 1, expires_in: 600 }
        : req.url === "/api/installs/poll" ? { status: "approved", license: license(j.key) } : {};
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(out));
    });
  });
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok({ srv, seen, url: `http://127.0.0.1:${srv.address().port}` })));
}

const tag = `E2E ${Math.random().toString(36).slice(2, 7)}`;
let server, browser, base, version, memrio;
const contexts = [];

before(async () => {
  if (skip) return;
  const home = mkdtempSync(join(tmpdir(), "memrd-e2e-"));
  const dist = mkdtempSync(join(tmpdir(), "memr-ui-e2e-"));
  execFileSync("node", ["build.mjs", `--out=${dist}`], { cwd: new URL("..", import.meta.url).pathname, stdio: "pipe" });
  execFileSync(BIN, ["init"], { env: { ...process.env, MEMR_HOME: home, MEMR_DATABASE_URL: ADMIN, MEMR_DB_ADMIN_PASSWORD: "x", MEMR_DB_PASSWORD: "x" }, stdio: "pipe" });
  const port = 20000 + Math.floor(Math.random() * 20000);
  memrio = await startMemrIoStub();
  server = spawn(BIN, ["serve"], { env: { ...process.env, MEMR_ACTIVATION_URL: memrio.url, MEMR_ISSUER_KEY: ISSUER.pub, MEMR_HOME: home, MEMR_DATABASE_URL: APP, MEMR_AUTH: "none", MEMR_LISTEN: `127.0.0.1:${port}`, MEMR_VIEWER_DIR: dist }, stdio: "ignore" });
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) { try { if ((await fetch(`${base}/healthz`)).ok) break; } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 200)); }
  version = (await (await fetch(`${base}/api/config`)).json()).version;
  const api = async (path, body) => { const r = await fetch(`${base}/api/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); const out = await r.json(); assert.ok(r.ok, `${path}: ${JSON.stringify(out)}`); return out; };
  const project = await api("entities", { kind: "project", name: `${tag} Garden` });
  await api("entities", { kind: "todo", name: `${tag} Dig the bed`, parent_id: project.id });
  await api("entities", { kind: "todo", name: `${tag} Loose to-do` });
  await api("events", { title: `${tag} Born`, start: "1990-05-04", lane: "life", importance: 9, source: "from-test" });
  await api("events", { title: `${tag} Started a job`, start: "2018-03", lane: "career", importance: 8, source: "from-test" });
  browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--no-sandbox"] });
});
after(async () => { await browser?.close(); server?.kill(); memrio?.srv.close(); });
afterEach(async () => { await Promise.all(contexts.splice(0).map((c) => c.close().catch(() => {}))); });

async function open(device, query = "timeline=0") {
  const context = await browser.newContext({ viewport: device.viewport, isMobile: device.phone, hasTouch: device.phone });
  contexts.push(context);
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") page.errors.push(m.text()); });
  await page.goto(`${base}/?${query}`);
  return page;
}
const text = (page, sel) => page.evaluate((s) => document.querySelector(s)?.innerText ?? "", sel);

test("memrd · the to-do list shows what the API holds", { skip }, async () => {
  const page = await open(DESKTOP);
  await page.getByText(`${tag} Loose to-do`).waitFor({ timeout: 8000 });
  await page.getByText(`${tag} Dig the bed`).waitFor({ timeout: 2000 });
  assert.deepEqual(page.errors, []);
});

test("memrd · a project opens on its tree with the to-do nested under it", { skip }, async () => {
  const page = await open(DESKTOP);
  await page.locator("#tasks .task-kinds [data-notes-kind=project]").click();
  await page.getByText(`${tag} Garden`).first().click();
  await page.locator("#tasks").getByText(`${tag} Dig the bed`).waitFor({ timeout: 8000 });
  assert.match(await text(page, "#tasks"), new RegExp(`Projects[\\s\\S]*${tag} Garden`));
  assert.deepEqual(page.errors, []);
});

test("memrd · adding a to-do in the page reaches the database", { skip }, async () => {
  const page = await open(DESKTOP);
  await page.locator("#tasks input[placeholder^='Add a to-do']").waitFor({ timeout: 8000 });
  await page.locator("#tasks input[placeholder^='Add a to-do']").fill(`${tag} Typed in`);
  await page.locator("#tasks button", { hasText: /^Add$/ }).first().click();
  await page.getByText(`${tag} Typed in`).waitFor({ timeout: 8000 });
  const found = await (await fetch(`${base}/api/notes?kind=todo`)).json();
  assert.ok(found.some((n) => n.name === `${tag} Typed in`));
});

test("memrd · any name can be an assignee, and it becomes a filter chip (none is built in)", { skip }, async () => {
  const page = await open(DESKTOP);
  await page.locator("#tasks input[placeholder^='Add a to-do']").waitFor({ timeout: 8000 });
  assert.equal(await page.locator("#tasks [data-todo-who='kyle']").count(), 0, "a name was built in");
  await page.locator("#tasks input[placeholder^='Add a to-do']").fill(`${tag} For Pat`);
  await page.locator("#tasks input[name=assignee]").fill("pat");
  await page.locator("#tasks button", { hasText: /^Add$/ }).first().click();
  await page.locator("#tasks [data-todo-who='pat']").waitFor({ timeout: 8000 });
  const found = await (await fetch(`${base}/api/notes?kind=todo`)).json();
  assert.equal(found.find((n) => n.name === `${tag} For Pat`)?.assignee, "pat");
});

test("memrd · a claimed to-do shows who holds it, a stale claim says so, and Release hands it back", { skip }, async () => {
  const send = async (method, path, body) => { const r = await fetch(`${base}/api/${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); const out = await r.json(); assert.ok(r.ok, `${path}: ${JSON.stringify(out)}`); return out; };
  const live = await send("POST", "entities", { kind: "todo", name: `${tag} Live claim` });
  const dead = await send("POST", "entities", { kind: "todo", name: `${tag} Dead claim` });
  const ago = (h) => new Date(Date.now() - h * 3600000).toISOString().replace(/\.\d+Z$/, "Z");
  await send("PATCH", `entities/${live.id}`, { meta: { status: "in_progress", claimed_by: "claude-1", claimed_at: ago(1) } });
  await send("PATCH", `entities/${dead.id}`, { meta: { status: "in_progress", claimed_by: "claude-2", claimed_at: ago(9) } });
  const found = await (await fetch(`${base}/api/notes?kind=todo&status=in_progress`)).json();
  assert.equal(found.find((n) => n.id === live.id)?.claimed?.stale, false);
  assert.equal(found.find((n) => n.id === dead.id)?.claimed?.stale, true, "9 hours without a renewal is stale");
  const page = await open(DESKTOP);
  page.on("dialog", (d) => void d.accept());
  await page.locator("#tasks").getByText(`${tag} Live claim`).waitFor({ timeout: 8000 });
  const group = await text(page, "#tasks");
  assert.match(group, /in progress/i);
  assert.match(group, /claude-1/);
  assert.match(group, /claude-2/);
  assert.match(group, /probably stopped/, "the dead claim is flagged");
  await page.locator(`#tasks [data-release="${dead.id}"]`).click();
  await page.locator(`#tasks [data-release="${dead.id}"]`).waitFor({ state: "detached", timeout: 8000 });
  const after = await (await fetch(`${base}/api/notes?kind=todo`)).json();
  const back = after.find((n) => n.id === dead.id);
  assert.equal(back.status, "open");
  assert.equal(back.meta.claimed_by, undefined, "the claim went with the release");
  assert.equal(after.find((n) => n.id === live.id)?.status, "in_progress", "the live one was not touched");
  assert.deepEqual(page.errors, []);
});

test("memrd · Claim in a to-do's panel takes it atomically; a second claimer is told who holds it", { skip }, async () => {
  const send = async (method, path, body) => { const r = await fetch(`${base}/api/${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { ok: r.ok, out: await r.json() }; };
  const todo = (await send("POST", "entities", { kind: "todo", name: `${tag} To claim` })).out;
  const page = await open(DESKTOP);
  await page.locator("#tasks").getByText(`${tag} To claim`).first().click();
  await page.locator(`[data-claim="${todo.id}"]`).click();
  await page.locator(`[data-release="${todo.id}"]`).first().waitFor({ timeout: 8000 });
  const mine = (await (await fetch(`${base}/api/notes?kind=todo&status=in_progress`)).json()).find((n) => n.id === todo.id);
  assert.equal(mine?.status, "in_progress");
  assert.equal(mine?.claimed?.by, "me");
  const second = (await send("POST", `entities/${todo.id}/claim`, { by: "claude-9" })).out;
  assert.equal(second.claimed, false);
  assert.equal(second.reason, "in_progress");
  assert.equal(second.held_by, "me");
  assert.deepEqual(page.errors, []);
});

for (const device of [DESKTOP, PHONE]) {
  test(`memrd · ${device.name} · the Timeline opens the graph, starts at the first event and Tasks leads back`, { skip }, async () => {
    const page = await open(device);
    await page.locator("#tasks").getByText(`${tag} Loose to-do`).waitFor({ timeout: 8000 });
    if (device.phone) {
      await page.locator(".tabbar [data-tab=feed]").click();
      await page.locator("[data-tl-view=graph]").click();
    } else await page.locator("[data-switch-view=list]").click();
    await page.locator("#timeline svg").first().waitFor({ timeout: 8000 });
    await page.waitForFunction(() => /19\d\d|20\d\d/.test(document.getElementById("timeline")?.innerText ?? ""), null, { timeout: 8000 });
    const axis = await text(page, "#timeline");
    assert.ok(!/\b1900\b/.test(axis), `the window still starts at the 1900 placeholder: ${axis.slice(0, 200)}`);
    if (device.phone) await page.locator(".tabbar [data-tab=tasks]").click();
    else await page.locator("[data-switch-view=tasks]").click();
    await page.locator("#tasks").getByText(`${tag} Loose to-do`).waitFor({ timeout: 8000 });
    assert.deepEqual(page.errors, []);
  });
}

test("memrd · Settings: add a lane, delete it, and see the version", { skip }, async () => {
  const page = await open(DESKTOP);
  await page.locator("#open-settings").click();
  const lane = `Lane ${tag.slice(4)}`;
  await page.locator(".lane-add-label").fill(lane);
  await page.locator("form.lane-add button[type=submit]").click();
  const row = page.locator(".lane-row", { has: page.locator(`input.lane-label[value="${lane}"]`) });
  await row.waitFor({ timeout: 8000 });
  page.once("dialog", (d) => d.accept());
  await row.locator("[data-act=delete]").click();
  await row.waitFor({ state: "detached", timeout: 8000 });
  await page.locator(".settings-tabs [data-tab=about]").click();
  await page.locator("#settings-dialog").getByText(version, { exact: false }).first().waitFor({ timeout: 4000 });
  assert.deepEqual(page.errors, []);
});

test("memrd · Settings · About: the updates section, and the automatic-upgrade setting is kept", { skip }, async () => {
  const page = await open(DESKTOP);
  const dlg = page.locator("#settings-dialog");
  const box = dlg.locator("input.upd-auto");
  await page.locator("#open-settings").click();
  await page.locator(".settings-tabs [data-tab=about]").click();
  await box.waitFor({ timeout: 4000 });
  assert.equal(await box.isChecked(), false, "off by default");
  // this test install has no updater: the commands to run by hand are shown, and there is no Upgrade now button
  await dlg.getByText("docker compose pull && docker compose up -d").waitFor({ timeout: 4000 });
  assert.equal(await dlg.locator("button.upd-now").isHidden(), true);
  await box.check();
  await dlg.getByText("takes effect once the updater is running", { exact: false }).waitFor({ timeout: 4000 });
  await page.reload();
  await page.locator("#open-settings").click();
  await page.locator(".settings-tabs [data-tab=about]").click();
  await box.waitFor({ timeout: 4000 });
  assert.equal(await box.isChecked(), true, "kept across a reload");
  await box.uncheck();
  await dlg.getByText("Off:", { exact: false }).waitFor({ timeout: 4000 });
  assert.deepEqual(page.errors, []);
});

test("memrd · Settings · About: the install's name becomes the title, is kept, and goes back to memr", { skip }, async () => {
  const page = await open(DESKTOP);
  const brand = page.locator("header.bar .home-link");
  await brand.waitFor({ timeout: 8000 });
  await page.waitForFunction(() => document.title === "memr", null, { timeout: 4000 });
  assert.equal((await brand.innerText()).trim(), "memr", "the default when unset");
  await page.locator("#open-settings").click();
  await page.locator(".settings-tabs [data-tab=about]").click();
  const input = page.locator("#settings-dialog input.install-name");
  await input.waitFor({ timeout: 4000 });
  const name = `<b>${tag}</b> & home`;
  await input.fill(name);
  await page.locator("#settings-dialog form.install-name-form button[type=submit]").click();
  await page.locator("#settings-dialog .install-name-result", { hasText: "Saved." }).waitFor({ timeout: 4000 });
  assert.equal(await page.title(), name, "the tab title changes at once");
  assert.equal((await brand.innerText()).trim(), name, "shown as text, not markup");
  assert.equal(await brand.locator("b").count(), 0);
  assert.equal(await brand.locator("img.brand-mark").count(), 1, "the logo stays");
  await page.reload();
  await page.waitForFunction((n) => document.title === n, name, { timeout: 4000 });
  assert.equal((await brand.innerText()).trim(), name, "kept by the service");
  await page.locator("#open-settings").click();
  await page.locator(".settings-tabs [data-tab=about]").click();
  await page.waitForFunction((n) => document.querySelector("#settings-dialog input.install-name")?.value === n, name, { timeout: 4000 });
  await input.fill("");
  await page.locator("#settings-dialog form.install-name-form button[type=submit]").click();
  await page.locator("#settings-dialog .install-name-result", { hasText: "memr again" }).waitFor({ timeout: 4000 });
  assert.equal(await page.title(), "memr");
  assert.deepEqual(page.errors, []);
});

test("memrd · Settings · memr.io: connect shows the code, the license arrives, and disconnecting forgets it", { skip }, async () => {
  const page = await open(DESKTOP);
  const dlg = page.locator("#settings-dialog");
  await page.locator("#open-settings").click();
  await page.locator(".settings-tabs [data-tab=memrio]").click();
  await dlg.getByText("Not connected to memr.io.").waitFor({ timeout: 4000 });
  await dlg.getByText("works fully without a connection", { exact: false }).waitFor({ timeout: 4000 });
  await dlg.locator("button.memrio-connect").click();
  // the code is shown while the (stub) memr.io approves, then the page follows to the connected state
  await dlg.getByText("Connected to memr.io.").waitFor({ timeout: 15000 });
  await dlg.getByText("Tunnel: off", { exact: false }).waitFor({ timeout: 4000 });
  // no tunnel yet: the plan that turns it on is bought on memr.io
  const link = dlg.getByRole("link", { name: "Get the self-hosted plan on memr.io" });
  await link.waitFor({ timeout: 4000 });
  assert.equal(await link.getAttribute("href"), "https://memr.io/app/?settings=installs");
  assert.deepEqual(memrio.seen.filter((u) => u === "/api/installs/start"), ["/api/installs/start"]);
  // a reload keeps it (the license is on disk)
  await page.reload();
  await page.locator("#open-settings").click();
  await page.locator(".settings-tabs [data-tab=memrio]").click();
  await dlg.getByText("Connected to memr.io.").waitFor({ timeout: 4000 });
  page.once("dialog", (d) => d.accept());
  await dlg.locator("button.memrio-disconnect").click();
  await dlg.getByText("Not connected to memr.io.").waitFor({ timeout: 4000 });
  assert.ok(memrio.seen.includes("/api/installs/deactivate"));
  assert.deepEqual(page.errors, []);
});

test("memrd · Settings · Usage: the calls an assistant made show up by note name, as text", { skip }, async () => {
  const session = `e2e-${tag.slice(4)}`;
  const tool = async (name, args) => {
    const r = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", "mcp-session-id": session }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    return JSON.parse((await r.json()).result.content[0].text);
  };
  await tool("search", { query: `${tag} nothing-matches-this-zzz` });
  const found = await tool("search", { query: `${tag} Garden` });
  const garden = found.results.find((x) => x.name === `${tag} Garden`);
  assert.ok(garden, "the project is found");
  await tool("get", { id: garden.id });
  const page = await open(DESKTOP);
  await page.locator("#open-settings").click();
  await page.locator(".settings-tabs [data-tab=usage]").click();
  const pane = page.locator("#settings-dialog");
  await pane.getByText("tool calls in", { exact: false }).waitFor({ timeout: 8000 });
  await pane.locator(".usage-table td", { hasText: `${tag} Garden` }).first().waitFor({ timeout: 4000 });
  assert.match(await pane.innerText(), /searches found nothing/);
  assert.ok((await pane.innerText()).includes(session), "the visit is named by the client's session id");
  assert.deepEqual(page.errors, []);
});

test("memrd · a built-in lane with events cannot be deleted, and the server's reason is shown", { skip }, async () => {
  const page = await open(DESKTOP);
  await page.locator("#open-settings").click();
  const row = page.locator(".lane-row", { has: page.locator("input.lane-label[value='Life']") });
  await row.waitFor({ timeout: 8000 });
  page.once("dialog", (d) => d.accept());
  await row.locator("[data-act=delete]").click();
  await page.locator(".lanes-error").getByText(/still has events/).waitFor({ timeout: 8000 });
});

test("memrd · Settings · Your data: the export downloads as one file with what is in the install", { skip }, async () => {
  const page = await open(DESKTOP);
  await page.locator("#open-settings").click();
  await page.locator(".settings-tabs [data-tab=data]").click();
  const waiting = page.waitForEvent("download");
  await page.locator("button.data-export").click();
  const download = await waiting;
  assert.match(download.suggestedFilename(), /^memr-export-\d{4}-\d{2}-\d{2}\.json$/);
  const x = JSON.parse(readFileSync(await download.path(), "utf8"));
  assert.deepEqual([x.format, x.version], ["memr-export", 1]);
  assert.ok(x.entries.some((e) => e.title === `${tag} Born`));
  assert.ok(x.lanes.some((l) => l.key === "life"));
  assert.equal(x.counts.entries, x.entries.length);
  await page.locator("#settings-dialog").getByText(`Downloaded ${x.counts.entries} entries`, { exact: false }).waitFor({ timeout: 4000 });
  assert.deepEqual(page.errors, []);
});

test("memrd · Settings · Your data: an export file is previewed, imported on confirm, and shows up", { skip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "memr-import-e2e-"));
  const id = `todo:imported-${tag.slice(4)}`, title = `${tag} Imported to-do`;
  const good = join(dir, "export.json"), bad = join(dir, "other.json");
  writeFileSync(good, JSON.stringify({ format: "memr-export", version: 1, links: [], history: [{ id: 1 }], entries: [
    { id, kind: "note", type: "todo", title, data: { status: "open" } },
  ] }));
  writeFileSync(bad, JSON.stringify({ hello: "world" }));
  const page = await open(DESKTOP);
  await page.locator("#open-settings").click();
  await page.locator(".settings-tabs [data-tab=data]").click();
  const dlg = page.locator("#settings-dialog");
  await dlg.locator("input.data-file").setInputFiles(bad);
  await dlg.getByText("That is not a memr export file.").waitFor({ timeout: 4000 });
  await dlg.locator("input.data-file").setInputFiles(good);
  await dlg.getByText("This adds 1 entry, 0 links and 0 lanes.").waitFor({ timeout: 8000 });
  // the preview kept nothing
  assert.ok(!(await (await fetch(`${base}/api/export`)).json()).entries.some((e) => e.id === id));
  await dlg.locator("button.data-import").click();
  await dlg.getByText("Added 1 entry, 0 links and 0 lanes.").waitFor({ timeout: 8000 });
  await page.locator("#tasks").getByText(title).waitFor({ timeout: 8000 });
  // the same file again: nothing to do, so no button
  await dlg.locator("input.data-file").setInputFiles(good);
  await dlg.getByText("1 entry is already here and is left as it is.").waitFor({ timeout: 8000 });
  assert.equal(await dlg.locator("button.data-import").isVisible(), false);
  // a page from elsewhere may not import
  const foreign = await fetch(`${base}/api/import`, { method: "POST", headers: { "content-type": "application/json", origin: "https://elsewhere.example" }, body: "{}" });
  assert.equal(foreign.status, 403);
  assert.deepEqual(page.errors, []);
});
