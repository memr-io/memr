import { test } from "node:test";
import assert from "node:assert/strict";

const { createLive } = await import("../src/lib/live.ts");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const deferred = () => { let resolve, reject; const p = new Promise((a, b) => { resolve = a; reject = b; }); return { p, resolve, reject }; };

// -- live ---------------------------------------------------------------------------------

test("a burst of changes is one refresh", async () => {
  let runs = 0;
  const live = createLive({ run: async () => { runs++; }, canRun: () => true, debounceMs: 15 });
  for (let i = 0; i < 6; i++) live.notify();
  await sleep(60);
  assert.equal(runs, 1);
});

test("a refresh waits while blocked and runs once when it settles; none overlap", async () => {
  let blocked = true, runs = 0, active = 0, maxActive = 0;
  const gate = deferred();
  const live = createLive({
    run: async () => { runs++; active++; maxActive = Math.max(maxActive, active); await gate.p; active--; },
    canRun: () => !blocked, debounceMs: 10,
  });
  live.notify();
  await sleep(40);
  assert.equal(runs, 0, "deferred while a navigation is loading");
  assert.equal(live.pending, true);
  blocked = false;
  live.settled();
  await sleep(30);
  assert.equal(runs, 1);
  live.notify();           // arrives while the first is still running
  await sleep(30);
  assert.equal(runs, 1, "never overlaps");
  gate.resolve();
  await sleep(60);
  assert.equal(runs, 2);
  assert.equal(maxActive, 1);
});

test("a failed refresh stays pending for the next trigger", async () => {
  let n = 0;
  const live = createLive({ run: async () => { if (++n < 3) throw new Error("offline"); }, canRun: () => true, debounceMs: 10, retryMs: 40 });
  live.notify();
  await sleep(30);
  assert.equal(n, 1);
  assert.equal(live.pending, true);
  await sleep(50);
  assert.equal(n, 2, "retried after the delay, not in a tight loop");
  await sleep(150);
  assert.equal(n, 3, "backed off, then succeeded");
  assert.equal(live.pending, false);
});
