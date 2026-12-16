// The app (dist/, from `npm run build`) against a real memrd (no sign-in mode) on a real database: what the stub-backed tests cannot
// say, that the Rust /api answers the way the app expects. Needs a database and the memrd binary: it is skipped unless the database is named, and fails if memrd is not built:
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
import { chromePath } from "./helpers.mjs";
import { DESKTOP, runScenarios } from "./scenarios.mjs";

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
  const dist = new URL("../dist", import.meta.url).pathname;
  assert.ok(existsSync(join(dist, "index.html")), "no app/dist: run `npm run build` first");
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
  offers: new Set(["undo", "pictures", "builtin-lane-delete", "usage"]),
  async api(method, path, body) {
    const r = await fetch(`${base}/api/${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const out = await r.json();
    assert.ok(r.ok, `${method} ${path}: ${JSON.stringify(out)}`);
    return out;
  },
  async tool(name, args, session) {
    const r = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", "mcp-session-id": session }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    return JSON.parse((await r.json()).result.content[0].text);
  },
  open: (device, path = "/todos") => open(device, path),
};
const { tag } = runScenarios(test, { before, afterEach }, async () => { await start(); return memrd; }, { skip, prefix: "memrd · " });

async function open(device, path = "/todos") {
  const context = await browser.newContext({ viewport: device.viewport, isMobile: device.phone, hasTouch: device.phone });
  contexts.push(context);
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") page.errors.push(m.text()); });
  await page.goto(base + path);
  return page;
}

test("memrd · Settings · About: the version is shown", { skip }, async () => {
  const page = await open(DESKTOP, "/settings?tab=about");
  await page.getByText(version, { exact: false }).first().waitFor({ timeout: 15_000 });
  assert.deepEqual(page.errors, []);
});

const T = { timeout: 15_000 };
const brand = (page) => page.getByRole("banner").getByRole("link").first();

test("memrd · Settings · About: the install's name becomes the title, is kept, and goes back to memr", { skip }, async () => {
  const page = await open(DESKTOP, "/settings?tab=about");
  await page.waitForFunction(() => document.title === "Settings · memr", null, T);
  const input = page.getByRole("textbox", { name: "Name of this install" });
  await input.waitFor(T);
  const name = `<b>${tag}</b> & home`;
  await input.fill(name);
  await page.getByRole("button", { name: "Save name" }).click();
  await page.getByRole("status").filter({ hasText: "Saved." }).waitFor(T);
  assert.equal(await page.title(), `Settings · ${name}`, "the tab title changes at once");
  await page.reload();
  await page.waitForFunction((n) => document.title === `Settings · ${n}`, name, T);
  await page.getByRole("link", { name, exact: true }).first().waitFor(T); // the header's brand, as text
  assert.equal(await page.locator("b").filter({ hasText: tag }).count(), 0, "shown as text, not markup");
  await page.waitForFunction((n) => document.querySelector('input[aria-label="Name of this install"]')?.value === n, name, T);
  await input.fill("");
  await page.getByRole("button", { name: "Save name" }).click();
  await page.getByRole("status").filter({ hasText: "memr again" }).waitFor(T);
  assert.equal(await page.title(), "Settings · memr");
  assert.equal(await page.getByRole("button", { name: "Sign out" }).count(), 0, "no sign-in here (MEMR_AUTH=none), so nothing to sign out of");
  assert.deepEqual(page.errors, []);
});

test("memrd · Settings · memr.io: connect shows the code, the license arrives, and disconnecting forgets it", { skip }, async () => {
  const page = await open(DESKTOP, "/settings?tab=memrio");
  await page.getByText("Not connected to memr.io.").waitFor(T);
  await page.getByText("works fully without a connection", { exact: false }).first().waitFor();
  await page.getByRole("button", { name: "Connect to memr.io" }).click();
  // the code is shown while the (stub) memr.io approves, then the page follows to the connected state
  await page.getByText("Connected to memr.io.").waitFor(T);
  await page.getByText("Tunnel: off", { exact: false }).first().waitFor();
  // no tunnel yet: the plan that turns it on is bought on memr.io
  await page.getByRole("link", { name: "Get the self-hosted plan on memr.io" }).waitFor();
  assert.deepEqual(memrio.seen.filter((u) => u === "/api/installs/start"), ["/api/installs/start"]);
  // a reload keeps it (the license is on disk)
  await page.reload();
  await page.getByText("Connected to memr.io.").waitFor(T);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Disconnect" }).click();
  await page.getByText("Not connected to memr.io.").waitFor(T);
  assert.ok(memrio.seen.includes("/api/installs/deactivate"));
  assert.deepEqual(page.errors, []);
});

test("memrd · the setup page's links open Settings at the import and at memr.io", { skip }, async () => {
  const links = [...readFileSync(new URL("../../crates/memr-server/src/setup.html", import.meta.url), "utf8").matchAll(/href="(\/[^"]*settings[^"]*)"/g)].map((m) => m[1]);
  assert.equal(links.length, 2, `setup.html links: ${links}`);
  for (const [path, shows] of [[links[0], "Export file to import"], [links[1], "Connect to memr.io"]]) {
    const page = await open(DESKTOP, path);
    await page.getByLabel(shows).or(page.getByRole("button", { name: shows })).first().waitFor(T);
    assert.deepEqual(page.errors, []);
  }
});

test("memrd · Settings · Your data: the export downloads as one file with what is in the install", { skip }, async () => {
  const page = await open(DESKTOP, "/settings?tab=data");
  const waiting = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download export" }).click(T);
  const download = await waiting;
  assert.match(download.suggestedFilename(), /^memr-export-\d{4}-\d{2}-\d{2}\.json$/);
  const x = JSON.parse(readFileSync(await download.path(), "utf8"));
  assert.deepEqual([x.format, x.version], ["memr-export", 1]);
  assert.ok(x.entries.some((e) => e.title === `${tag} Born`));
  assert.ok(x.lanes.some((l) => l.key === "life"));
  assert.equal(x.counts.entries, x.entries.length);
  await page.getByText(`Downloaded ${x.counts.entries} entries`, { exact: false }).waitFor(T);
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
  const page = await open(DESKTOP, "/settings?tab=data");
  await page.getByLabel("Export file to import").setInputFiles(file, T);
  await page.getByText("This adds 1 entry, 0 links, 0 lanes and 1 picture.").waitFor(T);
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByText("Added 1 entry, 0 links, 0 lanes and 1 picture.").waitFor(T);
  // the entry points at its own copy of the file, in this install
  const picture = (await (await fetch(`${base}/api/export`)).json()).entries.find((e) => e.id === id).data.picture;
  assert.equal(picture.mime, "image/png");
  assert.notEqual(picture.path, from);
  const { url } = await (await fetch(`${base}/api/picture-url?path=${encodeURIComponent(picture.path)}`)).json();
  assert.deepEqual(Buffer.from(await (await fetch(url)).arrayBuffer()), png);

  const waiting = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download with pictures (.zip)" }).click();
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
  const page = await open(DESKTOP, "/settings?tab=data");
  const file = page.getByLabel("Export file to import");
  await file.setInputFiles(bad, T);
  await page.getByText("That is not a memr export file.").waitFor(T);
  await file.setInputFiles(good);
  await page.getByText("This adds 1 entry, 0 links and 0 lanes.").waitFor(T);
  // the preview kept nothing
  assert.ok(!(await (await fetch(`${base}/api/export`)).json()).entries.some((e) => e.id === id));
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByText("Added 1 entry, 0 links and 0 lanes.").waitFor(T);
  await page.getByTestId("sidebar").getByRole("tab", { name: /To-dos/ }).click();
  await page.getByRole("link", { name: title }).first().waitFor(T);
  // the same file again: nothing to do, so no button
  await page.goto(`${base}/settings?tab=data`);
  await file.setInputFiles(good, T);
  await page.getByText("1 entry is already here and is left as it is.").waitFor(T);
  assert.equal(await page.getByRole("button", { name: "Import", exact: true }).count(), 0);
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
    const items = (page, re) => page.getByRole("link", { name: re });
    let page = await open(DESKTOP, `/notes/${encodeURIComponent(small)}?view=open`);
    await page.getByRole("heading", { name: `Few ${t}`, level: 2 }).waitFor(T);
    await page.getByRole("link", { name: `Inside 4 ${t}` }).first().waitFor(T);
    assert.equal(await items(page, new RegExp(`^Inside \\d ${t}$`)).count(), 5, "the page shows its 5");

    page = await open(DESKTOP, `/notes/${encodeURIComponent(big)}?view=open`);
    await page.getByRole("heading", { name: `Many ${t}`, level: 2 }).waitFor(T);
    const more = page.getByRole("button", { name: /^Show 20 more \(20 not shown\)$/ });
    await more.waitFor(T);
    assert.equal(await items(page, new RegExp(`^Item \\d{3} ${t}$`)).count(), 100);
    await more.click();
    await page.waitForFunction((t) => [...document.querySelectorAll("a")].filter((a) => new RegExp(`^Item \\d{3} ${t}$`).test(a.textContent)).length === 120, t, T);
    assert.equal(await page.getByRole("button", { name: /^Show \d+ more/ }).count(), 0, "nothing left to show");
    assert.deepEqual(page.errors, []);
  } finally {
    // the shared install's lists stay short for the other tests
    for (const id of made.reverse()) await fetch(`${base}/api/entities/${encodeURIComponent(id)}`, { method: "DELETE", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {});
  }
});
