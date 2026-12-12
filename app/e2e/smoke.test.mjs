// The built web app (dist/, from `npm run build`) served at /next/ as memrd will serve it, against a stub /api: the host seam,
// the memrd client and the router work together, and a deep link under /next/ falls back to index.html.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import { extname, join, normalize } from "node:path";
import { chromium } from "playwright-core";

const DIST = new URL("../dist/", import.meta.url).pathname;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json" };
const API = {
  config: { mode: "selfhost", version: "9.9.9", name: "Test install" },
  manifest: { lanes: [], span: { from: null, to: null }, chapters: [], counts: { events: 12, needs_date: 0, needs_detail: 0, undated: 0, entities: 34 } },
};

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  for (const c of ["google-chrome", "chromium", "chromium-browser", "google-chrome-stable"]) {
    try { return execFileSync("which", [c], { encoding: "utf8" }).trim(); } catch { /* next */ }
  }
  if (existsSync("/opt/pw-browsers/chromium")) return "/opt/pw-browsers/chromium";
  throw new Error("No Chrome found: set CHROME_PATH");
}

let server, browser, base;
before(async () => {
  assert.ok(existsSync(join(DIST, "index.html")), "run `npm run build` first");
  server = http.createServer((req, res) => {
    const path = decodeURIComponent(req.url.split("?")[0]);
    if (path.startsWith("/api/")) {
      const body = API[path.slice(5)];
      res.writeHead(body ? 200 : 404, { "content-type": "application/json" });
      return res.end(JSON.stringify(body ?? { error: "not found" }));
    }
    if (!path.startsWith("/next/") && path !== "/next") { res.statusCode = 404; return res.end(); }
    let file = normalize(join(DIST, path.slice("/next".length)));
    if (!file.startsWith(DIST)) { res.statusCode = 404; return res.end(); }
    if (!existsSync(file) || !extname(file)) file = join(DIST, "index.html");
    res.setHeader("content-type", TYPES[extname(file)] ?? "application/octet-stream");
    res.end(readFileSync(file));
  }).listen(0);
  base = `http://localhost:${server.address().port}`;
  browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--no-sandbox"] });
});
after(async () => { await browser?.close(); server?.close(); });

async function openPage(path, viewport = { width: 1280, height: 800 }) {
  const page = await browser.newPage({ viewport });
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  await page.goto(base + path);
  return page;
}

test("the front door opens to-dos, with the install's config and manifest", async () => {
  const page = await openPage("/next/");
  await page.getByText("12 events · 34 notes").waitFor({ timeout: 15_000 });
  assert.equal(new URL(page.url()).pathname, "/next/todos");
  assert.ok(await page.getByText("Test install").isVisible());
  assert.ok(await page.getByText("v9.9.9").isVisible());
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an address in the old app's form lands on the same place", async () => {
  const page = await openPage("/next/?tab=pages#entity=project%3Aphone-app");
  await page.waitForURL(/\/next\/entry\//, { timeout: 15_000 });
  assert.equal(decodeURIComponent(new URL(page.url()).pathname), "/next/entry/project:phone-app");
  await page.getByText("project:phone-app").first().waitFor();
  await page.close();
});

test("wide screens get a sidebar; following it changes the address and lights the item", async () => {
  const page = await openPage("/next/todos");
  const side = page.getByTestId("sidebar");
  await side.waitFor({ timeout: 15_000 });
  await side.getByRole("link", { name: /Pages/ }).click();
  await page.waitForURL(/\/next\/pages$/);
  assert.equal(await side.getByRole("link", { name: /Pages/ }).getAttribute("aria-current"), "page");
  assert.equal(await page.getByTestId("tabbar").count(), 0);
  await page.close();
});

test("phones get a tab bar instead", async () => {
  const page = await openPage("/next/timeline", { width: 390, height: 800 });
  const bar = page.getByTestId("tabbar");
  await bar.waitFor({ timeout: 15_000 });
  assert.equal(await bar.getByRole("link", { name: /Timeline/ }).getAttribute("aria-current"), "page");
  assert.equal(await page.getByTestId("sidebar").count(), 0);
  await bar.getByRole("link", { name: /Graph/ }).click();
  await page.waitForURL(/\/next\/timeline\/graph$/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an unknown address under /next/ still loads the app", async () => {
  const page = await openPage("/next/no/such/screen");
  await page.waitForFunction(() => document.body.innerText.trim().length > 0, null, { timeout: 15_000 });
  assert.deepEqual(page.errors, []);
  await page.close();
});
