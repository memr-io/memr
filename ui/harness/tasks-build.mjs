// node harness/tasks-build.mjs [outDir]  : builds the app against fixture data into outDir (default $TMP/memr-tasks).
// Serve it with any static server and open index.html?timeline=0 (Tasks) or ?timeline=1 (Timeline).
// The mock API (tasks-mock-api.ts) has latency and failure injection for the e2e tests; see the README.
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "../build-lib.mjs";

/** Bundle the app from `entry` (default entry-mock.ts: the fixture-backed client) into `outDir`; returns the directory. */
export async function buildHarness(outDir, { entry } = {}) {
  const out = resolve(outDir ?? join(tmpdir(), "memr-tasks"));
  await buildApp({ entry: entry ?? fileURLToPath(new URL("./entry-mock.ts", import.meta.url)), out, sourcemap: true });
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) console.log(await buildHarness(process.argv[2]));
