import { test } from "node:test";
import assert from "node:assert/strict";
import * as esbuild from "esbuild";

// picture.ts is TypeScript with browser calls only inside functions, so bundle it and import the pure parts.
const out = await esbuild.build({ entryPoints: ["src/picture.ts"], bundle: true, format: "esm", platform: "node", write: false });
const url = "data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64");
const m = await import(url);

test("a picture pointer is read from meta only when complete", () => {
  assert.deepEqual(m.pictureOf({ picture: { path: "a/b/c.jpg", mime: "image/jpeg", bytes: 3 } }), { path: "a/b/c.jpg", mime: "image/jpeg", bytes: 3 });
  assert.equal(m.pictureOf({}), null);
  assert.equal(m.pictureOf(undefined), null);
  assert.equal(m.pictureOf({ picture: { path: "x" } }), null);
});

test("fitWithin scales the long side down and never up", () => {
  assert.deepEqual(m.fitWithin(4000, 3000), { width: 1600, height: 1200 });
  assert.deepEqual(m.fitWithin(3000, 4000), { width: 1200, height: 1600 });
  assert.deepEqual(m.fitWithin(800, 600), { width: 800, height: 600 });
  assert.deepEqual(m.fitWithin(10000, 1), { width: 1600, height: 1 });
});

test("only big or large-dimension pictures are shrunk, and never a GIF", () => {
  assert.equal(m.needsShrink("image/jpeg", 100_000, 800, 600), false);
  assert.equal(m.needsShrink("image/jpeg", 100_000, 3000, 2000), true);
  assert.equal(m.needsShrink("image/png", 4 * 1024 * 1024, 800, 600), true);
  assert.equal(m.needsShrink("image/gif", 4 * 1024 * 1024, 5000, 5000), false);
});

test("the wrong kind of file is refused with a plain message", () => {
  assert.match(m.pictureProblem({ type: "image/svg+xml", size: 10 }), /JPEG, PNG, WebP or GIF/);
  assert.match(m.pictureProblem({ type: "application/pdf", size: 10 }), /JPEG/);
  assert.match(m.pictureProblem({ type: "image/png", size: 0 }), /empty/);
  assert.equal(m.pictureProblem({ type: "image/webp", size: 10 }), null);
});

test("the panel block shows add or replace and remove, and an editor-less view shows only the picture", () => {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  const none = m.pictureHtml("topic:x", {}, esc);
  assert.match(none, /Add picture/);
  assert.doesNotMatch(none, /Remove picture|<img/);
  const some = m.pictureHtml("topic:x", { picture: { path: "n/e/f.jpg", mime: "image/jpeg", bytes: 1 } }, esc);
  assert.match(some, /Replace picture/);
  assert.match(some, /Remove picture/);
  assert.match(some, /data-picture-path="n\/e\/f.jpg"/);
  const view = m.pictureHtml("topic:x", { picture: { path: "n/e/f.jpg", mime: "image/jpeg", bytes: 1 } }, esc, false);
  assert.match(view, /<img/);
  assert.doesNotMatch(view, /button|input/);
});
