import { test } from "node:test";
import assert from "node:assert/strict";

// normalize.ts is dependency-free; bundle it on the fly so plain node can import it.
const { normalizeText } = await import("../src/lib/normalize.ts");

test("literal \\n becomes a real newline, alongside real ones", () => {
  assert.equal(normalizeText("a\\n\\n- b\nc"), "a\n\n- b\nc");
});
test("CRLF and literal \\r\\n", () => {
  assert.equal(normalizeText("a\r\nb\\r\\nc"), "a\nb\nc");
});
test("code spans and fences are left alone", () => {
  assert.equal(normalizeText("use `\\n` here\\nnext"), "use `\\n` here\nnext");
  assert.equal(normalizeText("```\nx\\ny\n```\\nz"), "```\nx\\ny\n```\nz");
});
