// Serve a built web app (dist/ or dist-mock/) at / as memrd does, plus an optional stub /api, and drive it in headless Chrome.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import { extname, join, normalize } from "node:path";
import { chromium } from "playwright-core";

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json" };
export const DESKTOP = { width: 1280, height: 800 };
export const PHONE = { width: 390, height: 800 };

export function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  for (const c of ["google-chrome", "chromium", "chromium-browser", "google-chrome-stable"]) {
    try { return execFileSync("which", [c], { encoding: "utf8" }).trim(); } catch { /* next */ }
  }
  if (existsSync("/opt/pw-browsers/chromium")) return "/opt/pw-browsers/chromium";
  throw new Error("No Chrome found: set CHROME_PATH");
}

/** Serve `dir` (relative to app/) at /, answering /api/<name> from `api`. Returns { base, browser, open, close }. */
export async function start(dir, api = {}) {
  const DIST = new URL(`../${dir}/`, import.meta.url).pathname;
  if (!existsSync(join(DIST, "index.html"))) throw new Error(`no ${dir}/index.html: run the build first`);
  const server = http.createServer((req, res) => {
    const path = decodeURIComponent(req.url.split("?")[0]);
    if (path.startsWith("/api/")) {
      const body = api[path.slice(5)];
      res.writeHead(body ? 200 : 404, { "content-type": "application/json" });
      return res.end(JSON.stringify(body ?? { error: "not found" }));
    }
    let file = normalize(join(DIST, path));
    if (!file.startsWith(DIST)) { res.statusCode = 404; return res.end(); }
    if (!existsSync(file) || !extname(file)) file = join(DIST, "index.html");
    res.setHeader("content-type", TYPES[extname(file)] ?? "application/octet-stream");
    res.end(readFileSync(file));
  }).listen(0);
  const base = `http://localhost:${server.address().port}`;
  const browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--no-sandbox"] });
  /** Open a page; errors land on page.errors. `mock` seeds the mock client (window.__mockInit). */
  /** `init`: a script run before the app (for example one that sets globalThis.__memrHost). */
  /** `touch`: a phone with a touch screen (hasTouch, isMobile), for gestures sent through CDP. */
  const open = async (path, { viewport = DESKTOP, mock, init, touch = false } = {}) => {
    const page = await browser.newPage({ viewport, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
    page.errors = [];
    page.on("pageerror", (e) => page.errors.push(String(e)));
    if (mock) await page.addInitScript((m) => { window.__mockInit = m; }, mock);
    if (init) await page.addInitScript(init);
    await page.goto(base + path);
    return page;
  };
  return { base, browser, open, close: async () => { await browser.close(); server.close(); } };
}
