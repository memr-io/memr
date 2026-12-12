// The installable-web-app pieces: the manifest is valid and points at real icons, the page links it, and the service worker
// caches only its offline files (never anything fetched at run time).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const ui = new URL("..", import.meta.url).pathname;
const read = (p) => readFileSync(ui + p, "utf8");

test("the manifest is installable and its icons exist at the sizes it claims", () => {
  const m = JSON.parse(read("public/manifest.webmanifest"));
  assert.equal(m.display, "standalone");
  assert.equal(m.start_url, "./"); assert.equal(m.scope, "./");
  assert.ok(m.name && m.short_name);
  const sizes = new Set();
  for (const icon of m.icons) {
    const f = ui + "public/" + icon.src;
    assert.ok(existsSync(f), icon.src);
    const png = readFileSync(f);
    const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
    assert.equal(`${w}x${h}`, icon.sizes, icon.src);
    sizes.add(`${icon.sizes} ${icon.purpose}`);
  }
  for (const want of ["192x192 any", "512x512 any", "512x512 maskable"]) assert.ok(sizes.has(want), want);
});

test("the page links the manifest and the iOS home-screen tags", () => {
  const html = read("src/index.html");
  for (const s of ['rel="manifest" href="manifest.webmanifest"', 'rel="apple-touch-icon"', 'name="apple-mobile-web-app-capable" content="yes"', 'name="apple-mobile-web-app-title"'])
    assert.ok(html.includes(s), s);
});

test("the service worker caches only the offline page's files, and they exist", () => {
  const sw = read("public/sw.js");
  const list = JSON.parse(sw.match(/const OFFLINE = (\[[^\]]*\])/)[1].replaceAll("'", '"'));
  for (const f of list) assert.ok(existsSync(ui + "public/" + f), f);
  assert.equal((sw.match(/\.put\(|addAll\(/g) ?? []).length, 1, "the only cache write is the install-time addAll");
  execFileSync(process.execPath, ["--check", ui + "public/sw.js"]);
});
