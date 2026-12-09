// The real app against a real memrd (no sign-in mode) on a real database: what the fixture-backed tests cannot say, that the Rust /api answers
// the way the app expects. Needs a database and the memrd binary: it is skipped unless the database is named, and fails if memrd is not built:
//   MEMR_TEST_PG       admin connection string (as db/test.sh sets it), used once for `memrd init`
//   MEMR_TEST_PG_APP   the service's own role, used to serve
//   MEMRD_BIN          path to memrd (default ../target/debug/memrd)
// db/test.sh runs this after the Rust tests. Data it adds is prefixed "E2E <random>" and left behind (the database is a throwaway).
// The scenarios every backend shares are in scenarios.mjs (run here through the memrd driver); the tests below are memrd's own.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import crypto from "node:crypto";
import http from "node:http";
import zlib from "node:zlib";
import { chromium } from "playwright-core";
import { chromePath, DESKTOP } from "./helpers.mjs";
import { runScenarios } from "./scenarios.mjs";

const ADMIN = process.env.MEMR_TEST_PG, APP = process.env.MEMR_TEST_PG_APP;
const BIN = process.env.MEMRD_BIN ?? new URL("../../target/debug/memrd", import.meta.url).pathname;
const skip = !ADMIN || !APP ? "needs MEMR_TEST_PG and MEMR_TEST_PG_APP" : false;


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

let server, browser, base, version, memrio;
const contexts = [];

// Started once, by whichever `before` asks first (node:test may run this file's hooks and the scenarios' at the same time).
let started = null;
const start = () => (started ??= (async () => {
  // A missing binary is a failure, not a skip: a skip reads as a pass in a summary, and once hid that these tests never ran in CI.
  assert.ok(existsSync(BIN), `no memrd at ${BIN} (cargo build -p memrd, or set MEMRD_BIN)`);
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
  browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--no-sandbox"] });
})());
before(async () => { if (!skip) await start(); });
after(async () => { await browser?.close(); server?.kill(); memrio?.srv.close(); });
afterEach(async () => { await Promise.all(contexts.splice(0).map((c) => c.close().catch(() => {}))); });

// The memrd driver for the shared scenarios (scenarios.mjs): no sign-in (MEMR_AUTH=none), the API on the same origin.
const memrd = {
  name: "memrd",
  offers: new Set(["undo", "pictures", "timeline-mode", "builtin-lane-delete"]),
  async api(method, path, body) {
    const r = await fetch(`${base}/api/${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const out = await r.json();
    assert.ok(r.ok, `${method} ${path}: ${JSON.stringify(out)}`);
    return out;
  },
  open: (device, { query = "timeline=0", hash = "" } = {}) => open(device, query + (hash ? `#${hash}` : "")),
};
const { tag } = runScenarios(test, { before, afterEach }, async () => { await start(); return memrd; }, { skip, prefix: "memrd · " });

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

test("memrd · Settings · About: the version is shown", { skip }, async () => {
  const page = await open(DESKTOP);
  await page.locator("#open-settings").click();
  await page.locator(".settings-tabs [data-tab=about]").click();
  await page.locator("#settings-dialog").getByText(version, { exact: false }).first().waitFor({ timeout: 4000 });
  assert.deepEqual(page.errors, []);
});

test("memrd · Settings · About: the updates section, and the automatic-upgrade setting is kept", { skip }, async () => {
  const page = await open(DESKTOP);
  const dlg = page.locator("#settings-dialog");
  const box = dlg.locator("input.upd-auto:enabled"); // enabled once the saved setting has loaded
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

const crc32 = (d) => {
  let c = ~0;
  for (const b of d) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return ~c >>> 0;
};

// A .zip of these files, stored (as any zip program may make one).
function zipOf(files) {
  const locals = [], centrals = [];
  let at = 0;
  for (const [name, data] of Object.entries(files)) {
    const n = Buffer.from(name), d = Buffer.from(data), crc = crc32(d);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(d.length, 18); local.writeUInt32LE(d.length, 22); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(d.length, 20); central.writeUInt32LE(d.length, 24); central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(at, 42);
    locals.push(local, n, d); centrals.push(central, n);
    at += 30 + n.length + d.length;
  }
  const dir = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(centrals.length / 2, 8); end.writeUInt16LE(centrals.length / 2, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, dir, end]);
}

// The files of a .zip (stored or deflated), by name.
function unzip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  const files = {};
  for (let i = 0, p = buf.readUInt32LE(end + 16); i < buf.readUInt16LE(end + 10); i++) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), nameLen = buf.readUInt16LE(p + 28);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen), local = buf.readUInt32LE(p + 42);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28), data = buf.subarray(start, start + size);
    files[name] = method === 8 ? zlib.inflateRawSync(data) : data;
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return files;
}

test("memrd · Settings · Your data: a .zip brings its pictures in, and the export with pictures has them", { skip }, async () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const id = `note:zipped-${tag.slice(4)}`, title = `${tag} Zipped note`, from = `elsewhere/${id}/p.png`;
  const dir = mkdtempSync(join(tmpdir(), "memr-zip-e2e-")), file = join(dir, "memr-export.zip");
  writeFileSync(file, zipOf({
    "memr-export.json": JSON.stringify({ format: "memr-export", version: 1, links: [], history: [], entries: [
      { id, kind: "note", type: "note", title, data: { picture: { path: from, mime: "image/png", bytes: png.length } } },
    ] }),
    [`pictures/${from}`]: png,
  }));
  const page = await open(DESKTOP);
  await page.locator("#open-settings").click();
  await page.locator(".settings-tabs [data-tab=data]").click();
  const dlg = page.locator("#settings-dialog");
  await dlg.locator("input.data-file").setInputFiles(file);
  await dlg.getByText("This adds 1 entry, 0 links, 0 lanes and 1 picture.").waitFor({ timeout: 8000 });
  await dlg.locator("button.data-import").click();
  await dlg.getByText("Added 1 entry, 0 links, 0 lanes and 1 picture.").waitFor({ timeout: 8000 });
  // the entry points at its own copy of the file, in this install
  const picture = (await (await fetch(`${base}/api/export`)).json()).entries.find((e) => e.id === id).data.picture;
  assert.equal(picture.mime, "image/png");
  assert.notEqual(picture.path, from);
  const { url } = await (await fetch(`${base}/api/picture-url?path=${encodeURIComponent(picture.path)}`)).json();
  assert.deepEqual(Buffer.from(await (await fetch(url)).arrayBuffer()), png);

  const waiting = page.waitForEvent("download");
  await dlg.locator("button.data-export-zip").click();
  const download = await waiting;
  assert.match(download.suggestedFilename(), /^memr-export-\d{4}-\d{2}-\d{2}\.zip$/);
  const files = unzip(readFileSync(await download.path()));
  const x = JSON.parse(files["memr-export.json"].toString("utf8"));
  assert.deepEqual([x.format, x.version], ["memr-export", 1]);
  assert.ok(x.entries.some((e) => e.id === id));
  assert.deepEqual(files[`pictures/${picture.path}`], png);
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

test("memrd · Pages: a page holds its to-dos past the first 100 of the install, and a long list shows more on request", { skip }, async () => {
  await start();
  const t = Math.random().toString(36).slice(2, 8);
  const made = [];
  const add = async (body) => { const r = await memrd.api("POST", "entities", body); made.push(r.id); return r.id; };
  try {
    const small = await add({ kind: "project", name: `Few ${t}` });
    for (let i = 0; i < 5; i++) await add({ kind: "todo", name: `Inside ${i} ${t}`, meta: { status: "open" }, parent_id: small });
    // 120 newer to-dos elsewhere sort ahead of those five in the install's list
    const big = await add({ kind: "project", name: `Many ${t}` });
    for (let i = 0; i < 120; i += 20) {
      await Promise.all(Array.from({ length: 20 }, (_, k) => add({ kind: "todo", name: `Item ${String(i + k).padStart(3, "0")} ${t}`, meta: { status: "open" }, parent_id: big })));
    }
    const rows = (page) => page.locator("#tasks li.note-row");
    let page = await open(DESKTOP, `timeline=0#entity=${encodeURIComponent(small)}`);
    await page.locator("#tasks h1, #tasks h2", { hasText: `Few ${t}` }).first().waitFor({ timeout: 8000 });
    await page.locator("#tasks [data-todo-view=open]").click(); // a page opens on Inside (its tree)
    await page.waitForFunction(() => document.querySelectorAll("#tasks li.note-row").length === 5, null, { timeout: 4000 })
      .catch(async () => assert.fail(`the page shows ${await rows(page).count()} rows, not its 5: ${(await page.locator("#tasks").innerText()).slice(0, 600)}`));
    await page.locator("#tasks li.note-row", { hasText: `Inside 4 ${t}` }).waitFor({ timeout: 2000 });

    page = await open(DESKTOP, `timeline=0#entity=${encodeURIComponent(big)}`);
    const more = page.locator("#tasks [data-show-more]");
    await page.locator("#tasks h1, #tasks h2", { hasText: `Many ${t}` }).first().waitFor({ timeout: 8000 });
    await page.locator("#tasks [data-todo-view=open]").click();
    await more.waitFor({ timeout: 8000 });
    assert.equal(await rows(page).count(), 100);
    assert.match(await more.innerText(), /Show 20 more\s*20 not shown/);
    await more.click();
    await page.waitForFunction(() => document.querySelectorAll("#tasks li.note-row").length === 120, null, { timeout: 4000 });
    assert.equal(await more.count(), 0, "nothing left to show");
    assert.deepEqual(page.errors, []);
  } finally {
    // the shared install's lists stay short for the other tests
    for (const id of made.reverse()) await fetch(`${base}/api/entities/${encodeURIComponent(id)}`, { method: "DELETE", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {});
  }
});
