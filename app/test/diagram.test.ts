import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { diagramJob, isDiagram, readAnswer } from "../src/core/diagram.ts";
import type { Theme } from "../src/ui/theme.ts";

const pub = (f: string) => new URL(`../public/${f}`, import.meta.url);

test("only ```mermaid blocks are diagrams", () => {
  assert.equal(isDiagram("mermaid"), true);
  assert.equal(isDiagram(" Mermaid  title"), true);
  assert.equal(isDiagram("js"), false);
  assert.equal(isDiagram(""), false);
  assert.equal(isDiagram(undefined), false);
  assert.equal(isDiagram("mermaidx"), false);
});

test("the job carries the text and the theme's colors", () => {
  const t = { dark: true, page: "#16140f", pageAlt: "#1d1a13", surface: "#1d1a13", ink: "#ebe4d3", ink2: "#cbc2ab", accent: "#7fb89d", accentSoft: "#2a2c21", grid: "#443d2d", axis: "#574f3c", notice: "#3a2e16", danger: "#ff8a75" } as Theme;
  const j = diagramJob("flowchart LR\n A --> B", t);
  assert.equal(j.source, "flowchart LR\n A --> B");
  assert.equal(j.dark, true);
  assert.equal(j.themeVariables.primaryColor, "#2a2c21");
  assert.equal(j.themeVariables.primaryBorderColor, "#7fb89d");
  assert.equal(j.themeVariables.lineColor, "#cbc2ab");
  assert.equal(j.themeVariables.textColor, "#ebe4d3");
  assert.equal(j.scrollbar, "#574f3c");
  for (const [k, v] of Object.entries(j.themeVariables)) assert.equal(typeof v, "string", k);
  assert.ok(!Object.values(j.themeVariables).includes(undefined as never));
});

test("answers from the diagram page are read strictly", () => {
  assert.deepEqual(readAnswer({ type: "memr-diagram", event: "ready" }), { event: "ready" });
  assert.deepEqual(readAnswer({ type: "memr-diagram", event: "size", height: 120.2 }), { event: "size", height: 121, width: 0 });
  assert.deepEqual(readAnswer({ type: "memr-diagram", event: "size", height: 10, width: 1186.4 }), { event: "size", height: 10, width: 1187 });
  assert.deepEqual(readAnswer({ type: "memr-diagram", event: "pan", dy: -12 }), { event: "pan", dy: -12 });
  assert.deepEqual(readAnswer({ type: "memr-diagram", event: "pan", dy: 1e9 }), { event: "pan", dy: 2000 });
  assert.equal(readAnswer({ type: "memr-diagram", event: "pan", dy: "x" }), null);
  assert.deepEqual(readAnswer(JSON.stringify({ type: "memr-diagram", event: "size", height: 5e9 })), { event: "size", height: 20000, width: 0 });
  assert.deepEqual(readAnswer({ type: "memr-diagram", event: "error", message: "Parse error" }), { event: "error", message: "Parse error" });
  assert.equal(readAnswer({ type: "memr-diagram", event: "size", height: -1 }), null);
  assert.equal(readAnswer({ type: "other", event: "ready" }), null);
  assert.equal(readAnswer("not json"), null);
  assert.equal(readAnswer(null), null);
});

test("the diagram page loads only its own files, and Mermaid runs strict", () => {
  const html = readFileSync(pub("diagram.html"), "utf8");
  const srcs = [...html.matchAll(/<(?:script|link)[^>]*(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(srcs.sort(), ["diagram.css", "diagram.js", "vendor/mermaid/mermaid.min.js"]);
  assert.doesNotMatch(html, /<script>(?!<\/script>)|style="/, "no inline script or style (memr.io's CSP)");
  const js = readFileSync(pub("diagram.js"), "utf8");
  assert.match(js, /securityLevel: "strict"/);
  assert.match(js, /e\.source !== window\.parent/);
});

test("the vendored Mermaid is the recorded release", () => {
  const sum = createHash("sha256").update(readFileSync(pub("vendor/mermaid/mermaid.min.js"))).digest("hex");
  const readme = readFileSync(pub("vendor/mermaid/README.md"), "utf8");
  assert.equal(sum, "9b5293fd4b93ee841010d1089147c585d2a29a7f9605070d2a0d8d3c32f90820");
  assert.match(readme, new RegExp(`sha256 ${sum}`));
  assert.match(readFileSync(pub("vendor/mermaid/LICENSE"), "utf8"), /The MIT License/);
});
