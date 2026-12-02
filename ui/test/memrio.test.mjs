import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const { outputFiles } = await build({ entryPoints: ["src/memrio.ts"], bundle: true, format: "esm", write: false });
const { describeConnection } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64"));

const view = (over = {}) => ({ available: true, state: "none", plan: null, tunnel: false, expires: null, pending: null, error: null, ...over });
const NOW = 1_800_000_000;

test("not connected: says memr works without it and offers to connect", () => {
  const d = describeConnection(view(), NOW);
  assert.match(d.headline, /Not connected/);
  assert.match(d.details[0], /works fully without/);
  assert.deepEqual([d.canConnect, d.canDisconnect, d.waiting], [true, false, false]);
});

test("a build without an issuer key cannot connect", () => {
  assert.equal(describeConnection(view({ available: false }), NOW).canConnect, false);
});

test("waiting for approval hides the connect button", () => {
  const d = describeConnection(view({ pending: { user_code: "ABCD-1234", url: "u", expires: NOW + 300 } }), NOW);
  assert.match(d.headline, /Waiting for you to approve/);
  assert.deepEqual([d.canConnect, d.waiting], [false, true]);
  // an old code is not waited for
  assert.equal(describeConnection(view({ pending: { user_code: "x", url: "u", expires: NOW - 1 } }), NOW).waiting, false);
});

test("connected: plan, tunnel and the date, with a way to disconnect", () => {
  const d = describeConnection(view({ state: "active", plan: "personal", tunnel: true, expires: NOW + 5 * 86400 }), NOW);
  assert.equal(d.headline, "Connected to memr.io.");
  assert.ok(d.details.some((x) => /Tunnel: on/.test(x)));
  assert.ok(d.details.some((x) => /renews by itself/.test(x)));
  assert.deepEqual([d.canConnect, d.canDisconnect], [false, true]);
  assert.match(describeConnection(view({ state: "active", tunnel: false, expires: NOW + 1 }), NOW).details.join(" "), /Tunnel: off.*self-hosted plan/);
});

test("a license that lapsed: grace keeps working, read-only says nothing is deleted", () => {
  const g = describeConnection(view({ state: "grace", tunnel: true, expires: NOW - 3 * 86400 }), NOW);
  assert.match(g.headline, /needs renewing/);
  assert.match(g.details.join(" "), /expired 3 days ago.*Everything still works/);
  const r = describeConnection(view({ state: "read_only", expires: NOW - 20 * 86400 }), NOW);
  assert.match(r.headline, /lapsed/);
  assert.match(r.details.join(" "), /read-only.*nothing is deleted/);
  assert.equal(r.canDisconnect, true);
});

test("an invalid license shows why and can be forgotten", () => {
  const d = describeConnection(view({ state: "invalid", error: "the saved license is not valid for this install" }), NOW);
  assert.match(d.details[0], /not valid/);
  assert.equal(d.canDisconnect, true);
});
