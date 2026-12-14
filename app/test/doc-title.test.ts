import { test } from "node:test";
import assert from "node:assert/strict";
import { docTitle } from "../src/lib/doc-title.ts";

test("the tab title reads page, namespace, app", () => {
  assert.equal(docTitle("Kitchen remodel", "Home", "memr.io"), "Kitchen remodel · Home · memr.io");
  assert.equal(docTitle("To-dos", null, "memr"), "To-dos · memr");
});

test("a loading screen shows only the namespace and the app", () => {
  assert.equal(docTitle("…", "Home", "memr.io"), "Home · memr.io");
  assert.equal(docTitle("  ", undefined, "memr"), "memr");
});

test("a name repeated next to itself is shown once", () => {
  assert.equal(docTitle("memr", "memr", "memr.io"), "memr · memr.io");
  assert.equal(docTitle("Notes", "memr", "memr"), "Notes · memr");
});
