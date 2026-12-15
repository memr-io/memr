import { test } from "node:test";
import assert from "node:assert/strict";
import { lanesWithOff, pickerLanes, readLanesOff, shownEvents, toggleLane, writeLanesOff } from "../src/core/lane-filter.ts";

const lane = (key: string, hidden = false, position = 0) => ({ key, label: key, position, hidden, builtin: true });
const LANES = [lane("life"), lane("home"), lane("career"), lane("band", true), lane("travel")];

test("what was stored is read back, and anything unreadable counts as no lanes off", () => {
  assert.deepEqual([...readLanesOff(writeLanesOff(new Set(["travel", "career"])))], ["career", "travel"]);
  assert.equal(readLanesOff(null).size, 0);
  assert.equal(readLanesOff("").size, 0);
  assert.equal(readLanesOff("not json").size, 0);
  assert.equal(readLanesOff('{"a":1}').size, 0);
  assert.deepEqual([...readLanesOff('["home", 3, null]')], ["home"]);
});

test("a lane toggles off and back on, without changing the set it came from", () => {
  const none = new Set<string>();
  const one = toggleLane(none, "home");
  assert.deepEqual([...one], ["home"]);
  assert.equal(none.size, 0);
  assert.equal(toggleLane(one, "home").size, 0);
});

test("the picker offers the lanes with events, in the namespace's order, and never one hidden in Settings", () => {
  assert.deepEqual(pickerLanes(LANES, ["travel", "life", "band", "career", "life"]).map((l) => l.key), ["life", "career", "travel"]);
  assert.deepEqual(pickerLanes(LANES, []), []);
  assert.deepEqual(pickerLanes(LANES, ["unknown"]), []);
});

test("a view shows no event in a lane hidden in Settings or turned off in the picker", () => {
  const evs = [{ id: 1, lane: "life" }, { id: 2, lane: "band" }, { id: 3, lane: "travel" }, { id: 4, lane: "home" }];
  assert.deepEqual(shownEvents(evs, LANES, new Set()).map((e) => e.id), [1, 3, 4]);
  assert.deepEqual(shownEvents(evs, LANES, new Set(["travel", "home"])).map((e) => e.id), [1]);
});

test("the graph's lanes carry the picker's choice as hidden, leaving the rest as they were", () => {
  const out = lanesWithOff(LANES, new Set(["home"]));
  assert.deepEqual(out.map((l) => l.hidden), [false, true, false, true, false]);
  assert.equal(out[0], LANES[0]);
  assert.equal(LANES[1].hidden, false);
});
