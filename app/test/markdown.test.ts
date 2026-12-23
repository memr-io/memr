import { test } from "node:test";
import assert from "node:assert/strict";
import { columnWidths, linkTarget, linkWikis } from "../src/core/markdown.ts";

test("wikilinks become app links, or a missing marker", () => {
  const m = { launch: { id: "project:launch", kind: "project", title: "Launch" }, "sam": { id: "person:sam", kind: "person", title: "Sam" }, trip: { id: "ev 1", kind: "event", title: "Trip" } };
  assert.equal(linkWikis("See [[Launch]] and [[Sam|my friend]].", m), "See [Launch](memr:/notes/project%3Alaunch) and [my friend](memr:/entry/person%3Asam).");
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

test("table columns get one width for every row, from the longest cell", () => {
  const w = columnWidths([["Date", "Amount", "Note"], ["2001-01-01", "$1,000", "A long note that is wider than any column may be"], ["2001-02-01", "$2,000", ""]]);
  assert.equal(w.length, 3);
  assert.equal(w[0], Math.round(10 * 7.5 + 14)); // "2020-05-18" never breaks
  assert.equal(w[2], 220 + 14); // a long note wraps at the cap
  assert.equal(columnWidths([["a", "b"], ["c"]])[1], 48 + 14); // a short or missing cell still gets the minimum
  assert.equal(columnWidths([["x".repeat(40)]])[0], Math.round(40 * 7.5 + 14)); // one long word is not cut
});
