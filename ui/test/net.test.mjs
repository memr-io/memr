import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({ entryPoints: ["src/net.ts"], bundle: true, format: "esm", write: false });
const { withTimeout, fetchWithTimeout, sharedLoad, TimeoutError } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));
const never = () => new Promise(() => {});

test("withTimeout passes a result through and rejects a hung promise", async () => {
  assert.equal(await withTimeout(Promise.resolve(7), 50), 7);
  await assert.rejects(withTimeout(never(), 20, "The list"), (e) => e instanceof TimeoutError && /The list took too long/.test(e.message));
});

test("fetchWithTimeout aborts a stalled request with a TimeoutError, and passes a normal one through", async () => {
  let seen;
  const stalled = (_i, init) => new Promise((_, reject) => { seen = init.signal; init.signal.addEventListener("abort", () => reject(init.signal.reason)); });
  await assert.rejects(fetchWithTimeout(20, stalled)("http://x"), (e) => e instanceof TimeoutError);
  assert.ok(seen.aborted);
  const ok = await fetchWithTimeout(50, async () => "fine")("http://x");
  assert.equal(ok, "fine");
});

test("fetchWithTimeout honours the caller's own abort", async () => {
  const stalled = (_i, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
  const c = new AbortController();
  const p = fetchWithTimeout(5000, stalled)("http://x", { signal: c.signal });
  c.abort();
  await assert.rejects(p, /aborted/);
});

test("sharedLoad runs one load for concurrent callers and again after invalidate", async () => {
  let n = 0;
  const s = sharedLoad(async () => ++n);
  assert.deepEqual(await Promise.all([s.get(), s.get(), s.get()]), [1, 1, 1]);
  assert.equal(await s.get(), 1);
  s.invalidate();
  assert.equal(await s.get(), 2);
});

test("sharedLoad does not keep a failure, and a load that began before invalidate is not reused", async () => {
  let n = 0;
  const s = sharedLoad(async () => { if (++n === 1) throw new Error("boom"); return n; });
  await assert.rejects(s.get(), /boom/);
  assert.equal(await s.get(), 2);
  let release;
  let m = 0;
  const slow = sharedLoad(() => { const k = ++m; return new Promise((r) => { if (k === 1) release = () => r(k); else r(k); }); });
  const first = slow.get();
  slow.invalidate();
  assert.equal(await slow.get(), 2, "a read after a change must not get the pre-change scan");
  release();
  assert.equal(await first, 1);
});
