import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../src/lib/api.ts";
import { unreached } from "../src/lib/net.ts";

test("nothing answered: what the phone, the browsers and a time limit say", () => {
  for (const m of ["Network request failed", "Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource.", "The list took too long"]) assert.ok(unreached(new Error(m)), m);
  assert.ok(unreached(new ApiError(0, ["no answer"])));
});

test("an answer that says no is an answer", () => {
  assert.ok(!unreached(new ApiError(500, ["the connection to the database was lost"])));
  assert.ok(!unreached(new ApiError(404, ["not found"])));
  assert.ok(!unreached(new Error("A title is required.")));
  assert.ok(!unreached(null));
});
