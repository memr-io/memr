// Bundle an app that uses this UI into a directory: app.js, app.css, index.html (with content-hashed asset links) and the
// static assets. A host's build script calls this with its own entry (which configures the host and starts the app) and the
// pieces of HTML it adds to the shared page; `build.mjs` here is the self-hosted one.
//
//   buildApp({ entry, out, slots, sourcemap, watch, define, plugins })
//     entry   the host's entry file (it imports "@memr/ui", which this resolves to ./src)
//     out     where to write
//     slots   HTML to put at the page's <!--slot:NAME--> markers (head, header, more, dialogs), as an object or one string
//             with its own <!--slot:NAME--> markers in front of each piece (see viewer/cloud.html)
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

export const UI_DIR = dirname(fileURLToPath(import.meta.url));

/** Split "<!--slot:a--> html <!--slot:b--> html" into { a, b }. */
export function parseSlots(text) {
  const out = {};
  const re = /<!--slot:([a-z-]+)-->/g;
  const marks = [...text.matchAll(re)];
  marks.forEach((m, i) => { out[m[1]] = text.slice(m.index + m[0].length, marks[i + 1]?.index ?? text.length).trim(); });
  return out;
}

export function pageHtml(slots = {}) {
  let html = readFileSync(join(UI_DIR, "src/index.html"), "utf8");
  html = html.replace(/<!--slot:([a-z-]+)-->/g, (_m, name) => slots[name] ?? "");
  return html;
}

export async function buildApp({ entry, out, slots = {}, sourcemap = false, watch = false, define = {}, plugins = [], publicDirs = [] }) {
  if (typeof slots === "string") slots = parseSlots(slots);
  mkdirSync(out, { recursive: true });
  // Static assets (logo, icons) are copied into the output as they are.
  for (const dir of [join(UI_DIR, "public"), ...publicDirs]) if (existsSync(dir)) cpSync(dir, out, { recursive: true });

  const stamp = () => {
    const hash = (f) => createHash("sha256").update(readFileSync(`${out}/${f}`)).digest("hex").slice(0, 10);
    const html = pageHtml(slots)
      .replace('href="app.css"', `href="app.css?v=${hash("app.css")}"`)
      .replace('src="app.js"', `src="app.js?v=${hash("app.js")}"`);
    writeFileSync(`${out}/index.html`, html);
  };
  const options = {
    entryPoints: { app: entry },
    bundle: true,
    format: "esm",
    target: "es2022",
    outdir: out,
    alias: { "@memr/ui": join(UI_DIR, "src/lib.ts") },
    define,
    minify: true,
    sourcemap,
    legalComments: "linked",
    logLevel: "info",
    plugins: [...plugins, { name: "stamp", setup(build) { build.onEnd((r) => { if (!r.errors.length) stamp(); }); } }],
  };
  if (watch) await (await esbuild.context(options)).watch();
  else await esbuild.build(options);
}
