import { test } from "node:test";
import assert from "node:assert/strict";
import { markWords } from "../src/core/mark-words.ts";

test("the words of a search are marked, case ignored", () => {
  assert.deepEqual(markWords("We sailed the Boat home", "boat sail"), [
    { text: "We ", hit: false }, { text: "sail", hit: true }, { text: "ed the ", hit: false }, { text: "Boat", hit: true }, { text: " home", hit: false },
  ]);
});

test("no words, no marks; special characters are literal", () => {
  assert.deepEqual(markWords("a (b) c", "?"), [{ text: "a (b) c", hit: false }]);
  assert.deepEqual(markWords("cost: $5 (c++)", "c++"), [{ text: "cost: $5 (c++)", hit: false }]);
  assert.deepEqual(markWords("", "boat"), []);
});
