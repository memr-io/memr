import { test } from "node:test";
import assert from "node:assert/strict";
import { backTo, hrefOf, KEEP, segmentParams, visit, type Trail } from "../src/core/nav-history.ts";

const walk = (...hrefs: string[]) => hrefs.reduce<Trail>(visit, []);

test("Back after a search goes to the search, not the note before it", () => {
  const t = walk("/notes/a", "/search?q=boat", "/notes/b");
  assert.equal(backTo(t), "/search?q=boat");
});

test("stepping back (ours or the browser's) shortens the trail", () => {
  const t = visit(walk("/notes/a", "/search?q=boat", "/notes/b"), "/search?q=boat");
  assert.deepEqual(t, ["/notes/a", "/search?q=boat"]);
  assert.equal(backTo(t), "/notes/a");
});

test("the same address twice changes nothing; the first address has no Back", () => {
  const t = walk("/notes/a");
  assert.equal(visit(t, "/notes/a"), t);
  assert.equal(backTo(t), null);
});

test("the trail keeps the last KEEP addresses", () => {
  const t = walk(...Array.from({ length: KEEP + 10 }, (_, i) => `/notes/${i}`));
  assert.equal(t.length, KEEP);
  assert.equal(t[t.length - 1], `/notes/${KEEP + 9}`);
});

test("an address leaves out the params in its path and orders the rest", () => {
  assert.equal(hrefOf("/notes/x", { id: "x", type: "person" }, segmentParams(["notes", "[id]"])), "/notes/x?type=person");
  assert.equal(hrefOf("/search", { q: "a b", z: "1" }, []), "/search?q=a+b&z=1");
  assert.equal(hrefOf("/todos", {}, []), "/todos");
  assert.deepEqual(segmentParams(["pages", "[...rest]", "x"]), ["rest"]);
});
