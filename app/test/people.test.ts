import { test } from "node:test";
import assert from "node:assert/strict";
import { canAddKind, peopleCounts, peopleKind, peopleOf } from "../src/core/people.ts";
import type { EntitySummary, Limits } from "../src/lib/api.ts";

const e = (kind: string, name: string): EntitySummary => ({ id: `${kind}:${name}`, kind, name, subkind: null, sensitive: false });
const all = [e("person", "zoë"), e("person", "Ana"), e("place", "Oslo"), e("person", "Émile"), e("org", "Acme"), e("person", "item 10"), e("person", "item 9")];

test("the address picks the kind, people by default", () => {
  assert.equal(peopleKind(undefined), "person");
  assert.equal(peopleKind("place"), "place");
  assert.equal(peopleKind("org"), "org");
  assert.equal(peopleKind("todo"), "person");
});

test("one kind at a time, by name: case and accents ignored, numbers in order", () => {
  assert.deepEqual(peopleOf(all, "person").map((x) => x.name), ["Ana", "Émile", "item 9", "item 10", "zoë"]);
  assert.deepEqual(peopleOf(all, "place").map((x) => x.name), ["Oslo"]);
  assert.deepEqual(peopleCounts(all), { person: 5, place: 1, org: 1 });
  assert.deepEqual(peopleCounts([]), { person: 0, place: 0, org: 0 });
});

test("the add form follows the plan's allowed kinds", () => {
  const lim = (allowed_kinds: string[]) => ({ allowed_kinds } as Limits);
  assert.equal(canAddKind(null, "person"), true);
  assert.equal(canAddKind({}, "person"), true, "a plan answer without kinds leaves it to the server");
  assert.equal(canAddKind(lim(["all"]), "org"), true);
  assert.equal(canAddKind(lim(["person", "todo"]), "person"), true);
  assert.equal(canAddKind(lim(["todo"]), "place"), false);
});
