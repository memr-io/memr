// ```mermaid blocks are drawn as SVG by the diagram page in a sandboxed frame; a page without one never loads Mermaid.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { PHONE, start } from "./helpers.mjs";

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

test("a diagram wider than the page keeps body-size labels and scrolls sideways instead of shrinking them", async () => {
  const page = await h.open("/pages/project%3Adecisions", { viewport: PHONE });
  const frame = page.locator('iframe[title="Diagram"]').first();
  const inner = frame.contentFrame();
  await inner.locator("#diagram svg").waitFor({ timeout: 15_000 });
  const m = await inner.locator("#diagram").evaluate(async (root) => {
    await new Promise((r) => setTimeout(r, 300));
    const svg = root.querySelector("svg");
    const label = svg.querySelector(".nodeLabel, text");
    const scale = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
    return { labelPx: parseFloat(getComputedStyle(label).fontSize) * scale, scrolls: root.scrollWidth > root.clientWidth, tabindex: root.getAttribute("tabindex"), scrollbar: getComputedStyle(root).scrollbarColor, rootH: root.getBoundingClientRect().height, svgH: svg.getBoundingClientRect().height };
  });
  assert.ok(m.labelPx >= 14.9, `labels drawn at ${m.labelPx}px`);
  assert.ok(m.scrolls, "the diagram scrolls sideways");
  assert.equal(m.tabindex, "0", "the scrolling diagram can be reached with the keyboard");
  assert.equal(m.scrollbar, "rgb(196, 185, 160) rgba(0, 0, 0, 0)", "the scrollbar takes the theme's axis color, not the browser's white");
  // the frame is as tall as the diagram plus its scrollbar, so nothing is cut off
  await page.waitForFunction((h) => Math.abs(document.querySelector('iframe[title="Diagram"]').getBoundingClientRect().height - h) < 1.5, m.rootH);
  assert.ok(m.rootH >= m.svgH);
  assert.deepEqual(page.errors, []);
  await page.close();
});
