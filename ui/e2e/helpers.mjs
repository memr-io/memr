// Browser harness for the viewer's navigation and loading behaviour. It builds the app against the mock API
// (harness/tasks-mock-api.ts, which can add latency, hang or fail any call, and play a Realtime event), serves it,
// and drives it with Playwright (playwright-core + the system Chrome; set CHROME_PATH to use another binary).
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import http from "node:http";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { chromium } from "playwright-core";
import { buildHarness } from "../harness/tasks-build.mjs";

/** Close every page opened since the last call (use in afterEach, so a failed assertion doesn't leave browsers running). */
export async function closeAll(h) { await Promise.all((h.contexts ?? []).splice(0).map((c) => c.close().catch(() => {}))); }

export const PHONE = { name: "phone", viewport: { width: 390, height: 800 }, phone: true };
export const DESKTOP = { name: "desktop", viewport: { width: 1280, height: 800 }, phone: false };

export function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  for (const c of ["google-chrome", "chromium", "chromium-browser", "google-chrome-stable"]) {
    try { return execFileSync("which", [c], { encoding: "utf8" }).trim(); } catch { /* try the next */ }
  }
  if (existsSync("/opt/pw-browsers/chromium")) return "/opt/pw-browsers/chromium";
  throw new Error("No Chrome found: set CHROME_PATH");
}

export const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".map": "application/json", ".webmanifest": "application/manifest+json" };

/** Build the app (from `entry`, default src/main.ts) and serve it. Returns { url, browser, close }. */
export async function startHarness({ entry, prettyUrls = false } = {}) {
  const dir = await buildHarness(mkdtempSync(join(tmpdir(), "memr-e2e-")), { entry });
  const server = http.createServer((req, res) => {
    let path = decodeURIComponent(req.url.split("?")[0]);
    // prettyUrls: answer like Cloudflare's static assets, which redirect /x.html to /x and serve /x from x.html.
    if (prettyUrls && path.endsWith(".html") && path !== "/index.html") { res.writeHead(307, { location: path.slice(0, -5) }); res.end(); return; }
    if (prettyUrls && path !== "/" && !extname(path)) path += ".html";
    try {
      const file = join(dir, path === "/" ? "index.html" : path);
      if (!file.startsWith(dir)) throw new Error("outside");
      res.setHeader("content-type", TYPES[extname(file)] ?? "application/octet-stream");
      res.end(readFileSync(file));
    } catch { res.statusCode = 404; res.end(); }
  }).listen(0);
  const browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--no-sandbox"] });
  return { url: `http://localhost:${server.address().port}/index.html`, browser, close: async () => { await browser.close(); server.close(); } };
}

/**
 * Open the app. `mode`: "tasks" or "timeline". `mock` seeds window.__mockInit (e.g. { faults: { manifest: { hang: true } } }).
 * `query` adds URL parameters (e.g. loadTimeout=1500 to shorten the app's request timeout). Page errors are collected on `page.errors`.
 */
export async function open(h, { mode = "tasks", device = PHONE, mock = {}, query = "", wait = false } = {}) {
  const context = await h.browser.newContext({ viewport: device.viewport, isMobile: device.phone, hasTouch: device.phone, deviceScaleFactor: 1 });
  const page = await context.newPage();
  (h.contexts ??= []).push(context);
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") page.errors.push(m.text()); });
  await page.addInitScript((m) => {
    window.__mockInit = m;
    // Marker that survives only while this document does, so a test can tell a reload from an in-page switch.
    window.__docId = Math.random().toString(36).slice(2);
    // Every time a loading placeholder or a loading overlay is put on screen (the test for "quiet" refreshes).
    window.__loadingSeen = 0;
    new MutationObserver((muts) => { for (const mu of muts) for (const n of mu.addedNodes) if (n.nodeType === 1 && (n.matches?.(".boot-loading, .loading") || n.querySelector?.(".boot-loading, .loading"))) window.__loadingSeen++; })
      .observe(document, { childList: true, subtree: true });
  }, mock);
  const start = Date.now();
  await page.goto(`${h.url}?timeline=${mode === "timeline" ? 1 : 0}${query ? `&${query}` : ""}`);
  page.t0 = start;
  if (wait) await ready(page, mode);
  return page;
}

/** What each mode shows once it has loaded: the to-do list, or the event feed. */
export const ready = (page, mode = "tasks", timeout = 5000) =>
  page.waitForFunction((m) => (m === "tasks"
    ? !!document.querySelector("#tasks .note-group, #tasks .rows .note-row")
    : matchMedia("(max-width: 760px)").matches ? !!document.querySelector("#feed .feed-item") : /Started at Acme/.test(document.getElementById("timeline")?.innerText ?? "")), mode, { timeout });

export const activeTab = (page) => page.evaluate(() => [...document.querySelectorAll(".tabbar button.active")].map((b) => b.dataset.tab).join(","));
/** What the Pages pane is showing: "todos" (My to-dos), "pages" (the outline) or "page" (one page); "" while loading or on an error. */
export const shownKind = (page) => page.evaluate(() => document.getElementById("tasks")?.dataset.shown ?? "");
export const waitKind = (page, kind, timeout = 4000) => page.waitForFunction((k) => document.getElementById("tasks")?.dataset.shown === k, kind, { timeout });
export const tasksHeading = (page) => page.evaluate(() => document.querySelector("#tasks h2")?.textContent?.trim() ?? "");
export const tasksText = (page) => page.evaluate(() => document.getElementById("tasks")?.innerText ?? "");
export const loadingShown = (page) => page.evaluate(() => (window.__loadingSeen ?? 0));

/** The same navigation a person does: a bottom tab on a phone, the header switch and the sidebar on a wide screen. */
export async function goto(page, device, target) {
  if (device.phone) { await page.locator(`.tabbar [data-tab=${target === "timeline" ? "feed" : target}]`).click(); return; }
  if (target === "timeline") await page.locator("[data-switch-view=list]").click();
  else if (target === "tasks-mode") await page.locator("[data-switch-view=tasks]").click();
  else await page.locator(`#pages-nav [data-place=${target}]`).click();
}

/** Press Settings, once the app is listening: a press before it has started (it asks the service for its settings first) is lost. */
export async function openSettings(page) {
  await page.locator(".settings-tabs [data-tab]").first().waitFor({ state: "attached", timeout: 8000 });
  await page.locator("#open-settings").click();
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const setFaults = (page, faults) => page.evaluate((f) => { Object.assign(window.__mock.faults, f); }, faults);
export const emit = (page) => page.evaluate(() => window.__mock.emit());
export const calls = (page, name) => page.evaluate((n) => window.__mock.calls.filter((c) => c[0] === n).length, name);

/** Record everything the Pages pane shows from now on, so a test can see a stale view flash up and be replaced. */
export const trackKinds = (page) => page.evaluate(() => {
  window.__kinds = [];
  const read = () => document.getElementById("tasks").dataset.shown ?? "";
  const note = () => { const k = read(); if (k && window.__kinds[window.__kinds.length - 1] !== k) window.__kinds.push(k); };
  note();
  new MutationObserver(note).observe(document.getElementById("tasks"), { childList: true, subtree: true, attributes: true, attributeFilter: ["data-shown"] });
});
export const kindsSeen = (page) => page.evaluate(() => window.__kinds);
