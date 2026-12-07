import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({ entryPoints: ["src/install-name.ts"], bundle: true, format: "esm", write: false });
const { applyName, displayName, DEFAULT_NAME, MAX_NAME } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));

test("the name from /api/config, or memr when there is none", () => {
  assert.equal(DEFAULT_NAME, "memr");
  assert.equal(MAX_NAME, 60);
  assert.equal(displayName({ name: "Basement box" }), "Basement box");
  assert.equal(displayName({ name: "  padded  " }), "padded");
  for (const c of [{}, { name: null }, { name: "" }, { name: "   " }, { name: 5 }, null, undefined]) assert.equal(displayName(c), "memr");
});

// Just enough of a document for applyName: a header link holding the logo and a text node.
function fakeDoc(withLink = true) {
  const text = (t) => ({ nodeType: 3, textContent: t, remove() { link.childNodes.splice(link.childNodes.indexOf(this), 1); } });
  const img = { nodeType: 1, tagName: "IMG", remove() {} };
  const link = {
    childNodes: [img, text("memr.io")], attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; },
    append(n) { this.childNodes.push(n); },
  };
  return {
    title: "memr.io", link,
    querySelector: (sel) => (withLink && sel === "header.bar .home-link" ? link : null),
    createTextNode: text,
  };
}

test("applyName retitles the tab and replaces the header text as a text node, keeping the logo", () => {
  const doc = fakeDoc();
  const name = "<img src=x onerror=alert(1)> & co";
  applyName(doc, name);
  assert.equal(doc.title, name);
  assert.equal(doc.link.childNodes.length, 2);
  assert.equal(doc.link.childNodes[0].tagName, "IMG");
  assert.equal(doc.link.childNodes[1].nodeType, 3, "text, never markup");
  assert.equal(doc.link.childNodes[1].textContent, name);
  assert.equal(doc.link.attrs["aria-label"], `${name} home`);
  applyName(doc, "memr");
  assert.equal(doc.link.childNodes.length, 2, "a second call replaces, not appends");
  assert.equal(doc.link.childNodes[1].textContent, "memr");
});

test("applyName without a header still sets the title", () => {
  const doc = fakeDoc(false);
  applyName(doc, "Home");
  assert.equal(doc.title, "Home");
});
