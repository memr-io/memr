import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({ entryPoints: ["src/mdedit-ops.ts"], bundle: true, format: "esm", write: false });
const ops = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));

// "|" marks the caret, "[" "]" the selection, in the strings below.
const parse = (t) => {
  let start = t.indexOf("["), end;
  if (start >= 0) { t = t.replace("[", ""); end = t.indexOf("]"); t = t.replace("]", ""); }
  else { start = end = t.indexOf("|"); t = t.replace("|", ""); }
  return { value: t, start, end };
};
const show = (s) => s.start === s.end
  ? s.value.slice(0, s.start) + "|" + s.value.slice(s.start)
  : s.value.slice(0, s.start) + "[" + s.value.slice(s.start, s.end) + "]" + s.value.slice(s.end);
const run = (fn, t, ...a) => { const r = fn(parse(t), ...a); return r && show(r); };

test("toggleWrap wraps, unwraps inside and outside the selection", () => {
  assert.equal(run(ops.toggleWrap, "a [word] b", "**"), "a **[word]** b");
  assert.equal(run(ops.toggleWrap, "a [**word**] b", "**"), "a [word] b");
  assert.equal(run(ops.toggleWrap, "a **[word]** b", "**"), "a [word] b");
  assert.equal(run(ops.toggleWrap, "a wo|rd b", "**"), "a **[word]** b");
  assert.equal(run(ops.toggleWrap, "a |", "`", "`", "code"), "a `[code]`");
});

test("toggleWrap: empty caret inserts a placeholder; italic does not mistake bold", () => {
  assert.equal(run(ops.toggleWrap, "x | y", "**", "**", "bold"), "x **[bold]** y");
  assert.equal(run(ops.toggleWrap, "[**b**]", "*"), "*[**b**]*");
  assert.equal(run(ops.toggleWrap, "*[i]*", "*"), "[i]");
});

test("toggleLinePrefix toggles lists, tasks, quotes and headings across lines", () => {
  assert.equal(run(ops.toggleLinePrefix, "[a\nb]", "bullet"), "[- a\n- b]");
  assert.equal(run(ops.toggleLinePrefix, "[- a\n- b]", "bullet"), "[a\nb]");
  assert.equal(run(ops.toggleLinePrefix, "[- a\n- b]", "number"), "[1. a\n2. b]");
  assert.equal(run(ops.toggleLinePrefix, "[- a\n\n- b]", "task"), "[- [ ] a\n\n- [ ] b]");
  assert.equal(run(ops.toggleLinePrefix, "a|", "quote"), "> a|");
  assert.equal(run(ops.toggleLinePrefix, "x|", "h2"), "## x|");
  assert.equal(run(ops.toggleLinePrefix, "## x|", "h2"), "x|");
  assert.equal(run(ops.toggleLinePrefix, "## x|", "h1"), "# x|");
});

test("continueList continues, numbers, tasks, quotes; empty item ends the list", () => {
  assert.equal(run(ops.continueList, "- a|"), "- a\n- |");
  assert.equal(run(ops.continueList, "3. a|"), "3. a\n4. |");
  assert.equal(ops.continueList({ value: "- [x] a", start: 7, end: 7 }).value, "- [x] a\n- [ ] ");
  assert.equal(ops.continueList({ value: "- [ ] ", start: 6, end: 6 }).value, "");
  assert.equal(run(ops.continueList, "> q|"), "> q\n> |");
  assert.equal(run(ops.continueList, "- a\n- |"), "- a\n|");
  assert.equal(run(ops.continueList, "  - |"), "- |");
  assert.equal(run(ops.continueList, "> |"), "|");
  assert.equal(run(ops.continueList, "- ab|cd"), "- ab\n- |cd");
  assert.equal(run(ops.continueList, "|- a"), null);
  assert.equal(run(ops.continueList, "plain|"), null);
  assert.equal(run(ops.continueList, "```\n- a|\n```"), null);
});

test("indentLines indents and outdents list lines only", () => {
  assert.equal(run(ops.indentLines, "- a|", false), "  - a|");
  assert.equal(run(ops.indentLines, "  - a|", true), "- a|");
  assert.equal(run(ops.indentLines, "1. a|", false), "   1. a|");
  assert.equal(run(ops.indentLines, "[- a\n- b]", false), "[  - a\n  - b]");
  assert.equal(run(ops.indentLines, "- a|", true), "- a|");
  assert.equal(run(ops.indentLines, "text|", false), null);
});

test("links: insertLink, pasteUrl", () => {
  assert.equal(run(ops.insertLink, "[site]"), "[site]([url])");
  assert.equal(run(ops.pasteUrl, "[site]", "https://x.io/a"), "[site](https://x.io/a)|");
  assert.equal(run(ops.pasteUrl, "|", "https://x.io"), null);
  assert.equal(run(ops.pasteUrl, "[a b]", "not a url"), null);
  assert.equal(run(ops.insertLink, "[https://x.io]"), "[[link]](https://x.io)");
});

test("code block, rule, stats, minimalEdit", () => {
  assert.equal(run(ops.toggleCodeBlock, "[a\nb]"), "```\n[a\nb]\n```");
  assert.equal(run(ops.toggleCodeBlock, "[```\na\n```]"), "[a]");
  assert.match(ops.insertRule(parse("a|")).value, /^a\n\n---\n\n$/);
  assert.deepEqual(ops.stats("  two words\nhere "), { words: 3, chars: 17 });
  assert.deepEqual(ops.stats(""), { words: 0, chars: 0 });
  assert.deepEqual(ops.minimalEdit("abcdef", "abXdef"), { from: 2, to: 3, insert: "X" });
});
