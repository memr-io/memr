// node harness/run.mjs fixture.json out.png [width height theme fromYear toYear]
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as esbuild from "esbuild";
const [fixture, out, w = "1280", h = "760", theme = "light", from = "", to = ""] = process.argv.slice(2);
const dir = join(process.env.HARNESS_TMP ?? tmpdir(), "memr-harness");
mkdirSync(dir, { recursive: true });
await esbuild.build({ entryPoints: [new URL("./entry.ts", import.meta.url).pathname], bundle: true, format: "esm", outfile: join(dir, "entry.js"), define: { __HOSTED__: "false" }, logLevel: "error" });
await esbuild.build({ entryPoints: [new URL("../src/style.css", import.meta.url).pathname], bundle: true, outfile: join(dir, "style.css"), logLevel: "error" });
copyFileSync(fixture, join(dir, "fixture.json"));
writeFileSync(join(dir, "index.html"), `<!doctype html><meta charset=utf-8><meta http-equiv=Content-Security-Policy content=\"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'\"><link rel=stylesheet href=style.css><body style="margin:0;background:var(--page)"><main id=m><div id=timeline></div><aside id=panel hidden><button id=close class=close>×</button><div id=panel-body></div></aside></main><script type=module src=entry.js></script>`);
const url = `file://${join(dir, "index.html")}?w=${w}&h=${h}&theme=${theme}&from=${from}&to=${to}&fixture=fixture.json`;
// file:// fetch is blocked, so serve it.
import http from "node:http";
const srv = http.createServer((req, res) => { try { const p = join(dir, req.url.split("?")[0]); res.setHeader("content-type", p.endsWith(".js") ? "text/javascript" : p.endsWith(".css") ? "text/css" : p.endsWith(".json") ? "application/json" : "text/html"); res.end(readFileSync(p)); } catch { res.statusCode = 404; res.end(); } }).listen(0);
const port = srv.address().port;
try {
  await promisify(execFile)("google-chrome", ["--headless=new", "--no-sandbox", "--disable-gpu", `--window-size=${+w},${+h + 20}`, "--hide-scrollbars", "--virtual-time-budget=4000", `--screenshot=${resolve(out)}`, `http://localhost:${port}/index.html?w=${w}&h=${h}&theme=${theme}&from=${from}&to=${to}&fixture=fixture.json${process.env.PANEL ? "&panel=1" : ""}`], { timeout: 60000 });
} finally { srv.close(); }
