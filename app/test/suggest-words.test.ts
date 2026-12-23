import { test } from "node:test";
import assert from "node:assert/strict";
import { COMMON_SUBKINDS, lastPart, matchEntries, matchWords, withPart, wordsByUse } from "../src/lib/suggest-words.ts";
import { closeLink, openLink } from "../src/lib/mdedit-ops.ts";

test("words come once, the most used first, then common ones nobody has used", () => {
  assert.deepEqual(wordsByUse(["friend", "Band mate", null, "band mate", " ", "friend", "friend"], ["family", "Friend"]), ["friend", "Band mate", "family"]);
  assert.ok(wordsByUse([], COMMON_SUBKINDS.place).includes("city"));
});

test("matches: best first, not what is there already, nor what is typed out in full", () => {
  const words = ["friend", "family", "best friend", "bandmate"];
  assert.deepEqual(matchWords(words, "f"), ["friend", "family", "best friend"]);
  assert.deepEqual(matchWords(words, "", ["Friend"], 2), ["family", "best friend"]);
  assert.deepEqual(matchWords(words, "Friend"), ["best friend"]);
  assert.deepEqual(matchWords(words, "bmt"), [], "letters merely in order do not count");
});

test("a comma separated list is finished a part at a time", () => {
  assert.deepEqual(lastPart("bass, fr"), { before: ["bass"], typed: "fr" });
  assert.equal(withPart("bass, fr", "friend"), "bass, friend, ");
  assert.equal(withPart("fr", "friend"), "friend, ");
});

test("entries: the first ones until something is typed, then the best matches", () => {
  const all = [{ id: "a", name: "Launch" }, { id: "b", name: "\u2003Acme" }, { id: "c", name: "Relaunch" }];
  assert.deepEqual(matchEntries(all, "", 2).map((x) => x.id), ["a", "b"]);
  assert.deepEqual(matchEntries(all, "lau").map((x) => x.id), ["a", "c"]);
  assert.deepEqual(matchEntries(all, "acme").map((x) => x.id), ["b"]);
});

const at = (t: string) => ({ value: t.replace("^", ""), start: t.indexOf("^"), end: t.indexOf("^") });
const show = (s: { value: string; start: number }) => `${s.value.slice(0, s.start)}^${s.value.slice(s.start)}`;
test("a [[link being typed is found and finished", () => {
  assert.equal(openLink(at("see [[Ac^")), "Ac");
  for (const t of ["see [[Acme]] ^", "see [Ac^", "[[a\nb^", "[[Acme|the^"]) assert.equal(openLink(at(t)), null, t);
  assert.equal(show(closeLink(at("see [[Ac^ now"), "Acme Notes", "project:acme")), "see [[Acme Notes]]^ now");
  assert.equal(show(closeLink(at("see [[Ac^]] now"), "Acme Notes", "project:acme")), "see [[Acme Notes]]^ now", "the closing brackets the toolbar put in");
  assert.equal(show(closeLink(at("[[Ac^"), "A [b] | c", "note:a")), "[[note:a|A b c]]^", "a title a link cannot hold goes by id");
});
