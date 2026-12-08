import { test } from "node:test";
import assert from "node:assert/strict";
import * as esbuild from "esbuild";

// export.ts is TypeScript with browser calls only inside functions, so bundle it and import the pure parts.
const out = await esbuild.build({ entryPoints: ["src/export.ts"], bundle: true, format: "esm", platform: "node", write: false });
const m = await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));

const report = { added: 2, already_here: 0, links: 1, links_skipped: 0, lanes_added: 0, pictures_added: 0, pictures_dropped: 0, parents_dropped: 0 };

test("a .zip is told from JSON by its first bytes", () => {
  assert.equal(m.isZip(new Uint8Array([0x50, 0x4b, 3, 4, 20])), true);
  assert.equal(m.isZip(new Uint8Array([0x7b, 0x22])), false);
  assert.equal(m.isZip(new Uint8Array([0x50, 0x4b])), false);
});

test("a picked file is imported as a bundle or as a checked JSON document", async () => {
  assert.equal(typeof (await m.importerFor(new Blob([new Uint8Array([0x50, 0x4b, 3, 4, 0])]))), "function");
  const doc = JSON.stringify({ format: "memr-export", version: 1, entries: [], links: [], history: [{ id: 1 }] });
  assert.equal(typeof (await m.importerFor(new Blob([doc]))), "function");
  await assert.rejects(m.importerFor(new Blob(["{\"hello\": 1}"])), /not a memr export file/);
  await assert.rejects(m.importerFor(new Blob(["PK but not a zip"])), /not a JSON file/);
});

test("the report names pictures added, and why others were left out", () => {
  assert.deepEqual(m.describeImport(report, false), ["This adds 2 entries, 1 link and 0 lanes."]);
  assert.deepEqual(m.describeImport({ ...report, pictures_added: 3, pictures_dropped: 1 }, true), [
    "Added 2 entries, 1 link, 0 lanes and 3 pictures.",
    "1 picture left out: the file has no usable picture for it (only a .zip export carries pictures).",
  ]);
});
