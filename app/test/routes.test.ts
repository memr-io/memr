import { test } from "node:test";
import assert from "node:assert/strict";
import { fromLegacy, tabFor } from "../src/core/routes.ts";

test("old addresses go to the same place in the new app", () => {
  assert.equal(fromLegacy("", ""), "/todos");
  assert.equal(fromLegacy("?tab=notes", ""), "/pages");
  assert.equal(fromLegacy("?settings=about", ""), "/settings?tab=about");
  assert.equal(fromLegacy("?settings=", ""), "/settings");
  assert.equal(fromLegacy("?settings=<x>", ""), "/settings");
  assert.equal(fromLegacy("?tab=projects", ""), "/pages");
  assert.equal(fromLegacy("?timeline=1", ""), "/timeline");
  assert.equal(fromLegacy("?tab=pages", "#entity=project%3Aphone-app"), "/entry/project%3Aphone-app");
  assert.equal(fromLegacy("", "#event=e%201"), "/event/e%201");
  assert.equal(fromLegacy("", "#entity=%E0%A4%A"), "/entry/%25E0%25A4%25A");
});

test("the lit tab follows the path", () => {
  assert.equal(tabFor("/todos"), "todos");
  assert.equal(tabFor("/pages/"), "pages");
  assert.equal(tabFor("/pages/project:x"), "pages");
  assert.equal(tabFor("/timeline"), "timeline");
  assert.equal(tabFor("/timeline/graph"), "graph");
  assert.equal(tabFor("/entry/x"), null);
});
