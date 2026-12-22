import { test } from "node:test";
import assert from "node:assert/strict";
import { loadOf, type ListSpec } from "../src/core/notes.ts";

const list = (x: Partial<ListSpec>) => JSON.stringify(loadOf({ place: "todos", pageId: null, todoView: "open", todoWho: "all", treeShowDone: false, ...x }));

test("Open, Plan and each person's list read the same to-dos, so changing between them waits for nothing", () => {
  assert.equal(list({ todoView: "plan" }), list({}));
  assert.equal(list({ todoWho: "sam" }), list({}));
});

test("Done, and a note's page, are read for themselves", () => {
  assert.notEqual(list({ todoView: "done" }), list({}));
  assert.notEqual(list({ place: "pages", pageId: "project:a" }), list({}));
  assert.notEqual(list({ place: "pages", pageId: "project:a" }), list({ place: "pages", pageId: "project:b" }));
});
