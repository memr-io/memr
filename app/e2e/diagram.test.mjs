// ```mermaid blocks are drawn as SVG by the diagram page in a sandboxed frame; a page without one never loads Mermaid.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { start } from "./helpers.mjs";

let h;
before(async () => { h = await start("dist-mock"); });
after(async () => { await h?.close(); });

const mermaidFetched = (page) => {
  const seen = [];
  page.on("request", (r) => { if (r.url().includes("vendor/mermaid")) seen.push(r.url()); });
  return seen;
};

test("a ```mermaid block is drawn as an SVG diagram in a sandboxed frame", async () => {
  const page = await h.open("/pages/project%3Adecisions");
  const frame = page.locator('iframe[title="Diagram"]').first();
  await frame.waitFor({ timeout: 15_000 });
  assert.equal(await frame.getAttribute("sandbox"), "allow-scripts");
  const inner = frame.contentFrame();
  await inner.locator("#diagram svg").waitFor({ timeout: 15_000 });
  assert.equal(await inner.locator("#diagram svg").getAttribute("aria-roledescription"), "flowchart-v2");
  assert.ok((await inner.locator("#diagram").innerText()).includes("Decided"), "labels are drawn");
  // The frame grows to the diagram's height.
  await page.waitForFunction(() => document.querySelector('iframe[title="Diagram"]').getBoundingClientRect().height > 60);
  // Its source does not show as a code block.
  assert.ok(!(await page.innerText("body")).includes("Review -->|yes|"));
  // The frame is a separate origin: it cannot read the app's page.
  const reach = await inner.locator("body").evaluate(() => { try { return String(window.parent.document.title); } catch { return "blocked"; } });
  assert.equal(reach, "blocked");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a diagram Mermaid cannot read shows its text and why", async () => {
  const page = await h.open("/pages/project%3Adecisions");
  await page.getByRole("alert").filter({ hasText: "Diagram not drawn" }).waitFor({ timeout: 15_000 });
  assert.ok((await page.innerText("body")).includes("this is not --> a [ diagram"), "the text is shown instead");
  await page.close();
});

test("a page without a diagram never loads Mermaid", async () => {
  const page = await h.browser.newPage();
  const seen = mermaidFetched(page);
  await page.goto(h.base + "/pages/project%3Aacme");
  await page.getByRole("heading", { name: "Acme Notes", level: 2 }).waitFor({ timeout: 15_000 });
  await page.waitForTimeout(500);
  assert.equal(await page.locator("iframe").count(), 0);
  assert.deepEqual(seen, []);
  await page.close();
});
