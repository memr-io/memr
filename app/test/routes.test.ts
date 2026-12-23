import { test } from "node:test";
import assert from "node:assert/strict";
import { TABS, fromLegacy } from "../src/core/routes.ts";

test("old addresses go to the same place in the new app", () => {
  assert.equal(fromLegacy("", ""), "/todos");
  assert.equal(fromLegacy("?tab=notes", ""), "/notes");
  assert.equal(fromLegacy("?settings=about", ""), "/settings?tab=about");
  assert.equal(fromLegacy("?settings=", ""), "/settings");
  assert.equal(fromLegacy("?settings=<x>", ""), "/settings");
  assert.equal(fromLegacy("?tab=projects", ""), "/notes");
  assert.equal(fromLegacy("?timeline=1", ""), "/timeline");
  assert.equal(fromLegacy("?tab=pages", "#entity=project%3Aphone-app"), "/entry/project%3Aphone-app");
  assert.equal(fromLegacy("", "#event=e%201"), "/event/e%201");
  assert.equal(fromLegacy("", "#entity=%E0%A4%A"), "/entry/%25E0%25A4%25A");
});

test("five views (people are a type of note), so a phone's tab bar has room for every one", () => {
  assert.deepEqual(TABS.map((x) => x.tab), ["todos", "notes", "timeline", "changes", "settings"]);
});
