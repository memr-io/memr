import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({ entryPoints: ["src/api.ts"], bundle: true, format: "esm", write: false });
const { ApiError } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));

test("an ApiError made by another copy of the class (a host page's own client) still counts as one", () => {
  const other = Object.assign(new Error("Not found"), { name: "ApiError", status: 404, problems: ["Not found"] });
  assert.ok(other instanceof ApiError);
  assert.ok(new ApiError(400, ["bad"]) instanceof ApiError);
  assert.ok(!(new Error("plain") instanceof ApiError));
  assert.ok(!(Object.assign(new Error("x"), { status: 1, problems: [] }) instanceof ApiError), "the name must say so");
});
