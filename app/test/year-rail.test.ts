import assert from "node:assert/strict";
import { test } from "node:test";
import { stopAt, written } from "../src/core/year-rail.ts";

test("a finger on the strip is on one year, and past its ends on the first or last", () => {
  assert.deepEqual([-20, 0, 49, 50, 499, 500, 900].map((y) => stopAt(y, 10, 500)), [0, 0, 0, 1, 9, 9, 9]);
  assert.equal(stopAt(10, 1, 0), 0);
});

test("as many years are written as fit, with the first and the last among them", () => {
  assert.deepEqual([...written(5, 500, 16)], [0, 1, 2, 3, 4]);
  assert.deepEqual([...written(0, 500, 16)], []);
  assert.deepEqual([...written(1, 500, 16)], [0]);
  for (const n of [2, 7, 40, 41, 90, 126]) for (const h of [200, 480, 700]) {
    const at = [...written(n, h, 16)].sort((a, b) => a - b);
    assert.equal(at[at.length - 1], n - 1);
    assert.equal(at[0], 0, `${n} in ${h}`);
    for (let i = 1; i < at.length; i++) assert.ok(((at[i]! - at[i - 1]!) * h) / n >= 15.99, `${n} in ${h}: ${at}`);
  }
});
