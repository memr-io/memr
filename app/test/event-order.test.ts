import { test } from "node:test";
import assert from "node:assert/strict";
import { inOrder } from "../src/core/event-order.ts";

const ids = (es: { id: string }[]) => es.map((e) => e.id).join(" ");
const events = [{ id: "a", start: "2013-06" }, { id: "b", start: "2017" }, { id: "c", start: "2017" }, { id: "x", start: null }];

test("newest first turns the list around, and events with no date stay last", () => {
  assert.equal(ids(inOrder(events, false)), "a b c x");
  assert.equal(ids(inOrder(events, true)), "c b a x");
  assert.equal(ids(events), "a b c x", "the list it was given is left alone");
});
