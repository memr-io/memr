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
  const page = await h.open("/notes/project%3Adecisions");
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
  const page = await h.open("/notes/project%3Adecisions");
  await page.getByRole("alert").filter({ hasText: "Diagram not drawn" }).waitFor({ timeout: 15_000 });
  assert.ok((await page.innerText("body")).includes("this is not --> a [ diagram"), "the text is shown instead");
  await page.close();
});

test("a page without a diagram never loads Mermaid", async () => {
  const page = await h.browser.newPage();
  const seen = mermaidFetched(page);
  await page.goto(h.base + "/notes/project%3Aacme");
  await page.getByRole("heading", { name: "Acme Notes", level: 2 }).waitFor({ timeout: 15_000 });
  await page.waitForTimeout(500);
  assert.equal(await page.locator("iframe").count(), 0);
  assert.deepEqual(seen, []);
  await page.close();
});

test("a diagram wider than the page keeps body-size labels and scrolls sideways instead of shrinking them", async () => {
  const page = await h.open("/notes/project%3Adecisions", { viewport: PHONE });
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

test("the text column is centered, and a wide diagram grows out evenly from it to the screen's edges, and no further", async () => {
  const page = await h.open("/notes/project%3Abacklog", { viewport: { width: 1700, height: 900 } });
  const frame = page.locator('iframe[title="Diagram"]').first();
  await frame.contentFrame().locator("#diagram svg").waitFor({ timeout: 15_000 });
  await page.waitForFunction(() => document.querySelector('iframe[title="Diagram"]').getBoundingClientRect().width > 920);
  const m = await page.evaluate(() => {
    const f = document.querySelector('iframe[title="Diagram"]').getBoundingClientRect();
    const text = [...document.querySelectorAll("div")].find((d) => d.textContent === "Open work that is not needed for launch.");
    // the screen's scrolling element and the column inside it
    let col = text, sc = text;
    while (sc && !["auto", "scroll"].includes(getComputedStyle(sc).overflowY)) { col = sc; sc = sc.parentElement; }
    const c = col.getBoundingClientRect(), s = sc.getBoundingClientRect(), t = text.getBoundingClientRect();
    return { frameL: f.left, frameR: f.right, colL: c.left, colR: c.right, colW: c.width, sL: s.left, sR: s.left + sc.clientWidth, textL: t.left, textAlign: getComputedStyle(text).textAlign };
  });
  assert.ok(m.colW <= 920, `the text keeps its column (${m.colW}px)`);
  assert.ok(Math.abs((m.colL - m.sL) - (m.sR - m.colR)) <= 2, `the column is centered (${m.colL - m.sL} left, ${m.sR - m.colR} right)`);
  assert.ok(m.textL - m.colL < 20 && m.textAlign !== "center", "its text stays left-aligned");
  assert.ok(m.frameL >= m.sL + 16 - 1 && m.frameR <= m.sR - 16 + 1, `the frame stays inside the edges (${m.frameL}..${m.frameR} of ${m.sL}..${m.sR})`);
  assert.ok(Math.abs((m.colL - m.frameL) - (m.frameR - m.colR)) <= 2, `the frame grows out evenly (${m.colL - m.frameL} left, ${m.frameR - m.colR} right)`);
  // the diagram fits at full size, so it does not scroll
  const scrolls = await frame.contentFrame().locator("#diagram").evaluate((r) => r.scrollWidth > r.clientWidth);
  assert.equal(scrolls, false);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a middle-button drag grabs the diagram: it pans sideways, and up and down scrolls the page", async () => {
  const page = await h.open("/notes/project%3Abacklog", { viewport: { width: 700, height: 420 } });
  const frame = page.locator('iframe[title="Diagram"]').first();
  const root = frame.contentFrame().locator("#diagram");
  await root.locator("svg").waitFor({ timeout: 15_000 });
  await frame.scrollIntoViewIfNeeded();
  const box = await frame.boundingBox();
  const x = box.x + box.width / 2, y = box.y + Math.min(box.height / 2, 60);
  const before = await root.evaluate((r) => r.scrollLeft);
  const pageBefore = await page.evaluate(() => [...document.querySelectorAll("div")].find((d) => d.scrollHeight > d.clientHeight + 10 && getComputedStyle(d).overflowY !== "visible")?.scrollTop ?? 0);
  await page.mouse.move(x, y);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(x - 150, y - 40, { steps: 8 });
  await page.mouse.up({ button: "middle" });
  // The frame handles the moves in its own time and asks the page to scroll by a message, so give both a moment to arrive.
  const after = await root.evaluate(async (r, want) => {
    for (const end = Date.now() + 3000; r.scrollLeft < want && Date.now() < end;) await new Promise((ok) => setTimeout(ok, 20));
    return r.scrollLeft;
  }, before + 100);
  assert.ok(after - before >= 100, `dragging left by 150px panned it right (${before} -> ${after})`);
  const pageAfter = await page.evaluate(async (from) => {
    const top = () => [...document.querySelectorAll("div")].find((d) => d.scrollHeight > d.clientHeight + 10 && getComputedStyle(d).overflowY !== "visible")?.scrollTop ?? 0;
    for (const end = Date.now() + 3000; top() <= from && Date.now() < end;) await new Promise((ok) => setTimeout(ok, 20));
    return top();
  }, pageBefore);
  assert.ok(pageAfter > pageBefore, `dragging up scrolled the page down (${pageBefore} -> ${pageAfter})`);
  assert.deepEqual(page.errors, []);
  await page.close();
});
