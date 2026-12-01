// The self-hosted app: src/entry.ts against memrd's same-origin /api, into dist/ (or --out=DIR). memrd serves that directory.
import { buildApp, UI_DIR } from "./build-lib.mjs";
import { join } from "node:path";

const outArg = process.argv.find((a) => a.startsWith("--out="))?.slice(6);
await buildApp({
  entry: join(UI_DIR, "src/entry.ts"),
  out: outArg ?? join(UI_DIR, "dist"),
  sourcemap: true,
  watch: process.argv.includes("--watch"),
});
