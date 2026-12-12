import { test } from "node:test";
import assert from "node:assert/strict";
import { linkTarget, linkWikis } from "../src/core/markdown.ts";

test("wikilinks become app links, or a missing marker", () => {
  const m = { launch: { id: "project:launch", kind: "project", title: "Launch" }, "sam": { id: "person:sam", kind: "person", title: "Sam" }, trip: { id: "ev 1", kind: "event", title: "Trip" } };
  assert.equal(linkWikis("See [[Launch]] and [[Sam|my friend]].", m), "See [Launch](memr:/pages/project%3Alaunch) and [my friend](memr:/entry/person%3Asam).");
  assert.equal(linkWikis("[[Trip]]", m), "[Trip](memr:/event/ev%201)");
  assert.equal(linkWikis("[[Nowhere]]", m), "[Nowhere](memr:missing)");
  assert.equal(linkWikis("line\\nnext", {}), "line\nnext");
});

test("link targets: app, outside, missing, refused", () => {
  assert.deepEqual(linkTarget("memr:/pages/x"), { app: "/pages/x" });
  assert.deepEqual(linkTarget("memr:missing"), { missing: true });
  assert.deepEqual(linkTarget("#entity=todo%3Aa"), { app: "/entry/todo%3Aa" });
  assert.deepEqual(linkTarget("https://memr.io"), { url: "https://memr.io" });
  assert.equal(linkTarget("javascript:alert(1)"), null);
  assert.equal(linkTarget("data:text/html,x"), null);
});
