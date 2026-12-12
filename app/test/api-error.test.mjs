import { test } from "node:test";
import assert from "node:assert/strict";

const { ApiError } = await import("../src/lib/api.ts");

test("an ApiError made by another copy of the class (a host page's own client) still counts as one", () => {
  const other = Object.assign(new Error("Not found"), { name: "ApiError", status: 404, problems: ["Not found"] });
  assert.ok(other instanceof ApiError);
  assert.ok(new ApiError(400, ["bad"]) instanceof ApiError);
  assert.ok(!(new Error("plain") instanceof ApiError));
  assert.ok(!(Object.assign(new Error("x"), { status: 1, problems: [] }) instanceof ApiError), "the name must say so");
});
