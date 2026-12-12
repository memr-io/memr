import { test } from "node:test";
import assert from "node:assert/strict";

const { displayName, DEFAULT_NAME, MAX_NAME } = await import("../src/lib/install-name.ts");

test("the name from /api/config, or memr when there is none", () => {
  assert.equal(DEFAULT_NAME, "memr");
  assert.equal(MAX_NAME, 60);
  assert.equal(displayName({ name: "Basement box" }), "Basement box");
  assert.equal(displayName({ name: "  padded  " }), "padded");
  for (const c of [{}, { name: null }, { name: "" }, { name: "   " }, { name: 5 }, null, undefined]) assert.equal(displayName(c), "memr");
});
