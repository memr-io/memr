import { test } from "node:test";
import assert from "node:assert/strict";
import { revealBy } from "../src/core/reveal.ts";

const view = { top: 100, bottom: 500 };

test("a field behind the keyboard is scrolled to just above it, and one in view stays put", () => {
  assert.equal(revealBy({ top: 600, bottom: 650 }, view), 162);
  assert.equal(revealBy({ top: 200, bottom: 250 }, view), 0);
  assert.equal(revealBy({ top: 40, bottom: 90 }, view), 0);
});

test("a field taller than the room left keeps its top in view", () => {
  assert.equal(revealBy({ top: 300, bottom: 1000 }, view), 188);
});
