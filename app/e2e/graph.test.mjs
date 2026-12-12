// The timeline graph against the mock client (e2e/mock; dist-mock/): it draws, opens an event, and pans and zooms.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { PHONE, start } from "./helpers.mjs";

let h;
before(async () => { h = await start("dist-mock"); });
after(async () => { await h?.close(); });

const ticks = (page) => page.$$eval("svg text", (els) => els.map((e) => e.textContent).filter((t) => /^\d{4}$/.test(t)));

test("the graph fits the life, with cards for the milestones, and a card opens its event", async () => {
  const page = await h.open("/timeline/graph");
  const born = page.getByRole("button", { name: /^Born, / });
  await born.waitFor({ timeout: 15_000 });
  assert.ok(await page.getByRole("button", { name: /^First job, / }).isVisible());
  const years = await ticks(page);
  assert.ok(years.includes("1990") && years.includes("2020"), `fits the life: ${years}`);
  await page.getByText("today").waitFor();
  // the cards come in time order, so Tab goes through the life from the start
  const dates = await page.getByRole("button", { name: /, \d{4}(-\d{2})*$/ }).evaluateAll((els) => els.map((e) => e.getAttribute("aria-label").split(", ").pop()));
  assert.ok(dates.length >= 2, `cards: ${dates}`);
  assert.deepEqual(dates, [...dates].sort(), `cards in time order: ${dates}`);
  await page.getByRole("button", { name: /^First job, / }).click();
  await page.waitForURL(/\/event\/ev(%3A|:)first-job$/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("zoom and drag move the window, and Fit brings the whole life back", async () => {
  const page = await h.open("/timeline/graph");
  await page.getByRole("button", { name: /^Born, / }).waitFor({ timeout: 15_000 });
  const before = await ticks(page);
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  const zoomed = await ticks(page);
  assert.notDeepEqual(zoomed, before, "zooming changes the axis");
  // Drag to the right: earlier years come into view.
  const box = await page.locator('[aria-label^="Timeline graph"]').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 40);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 200, box.y + box.height - 40, { steps: 8 });
  await page.mouse.up();
  const dragged = await ticks(page);
  assert.ok(Number(dragged[0]) < Number(zoomed[0]), `dragging right shows earlier years: ${zoomed[0]} → ${dragged[0]}`);
  await page.getByRole("button", { name: "Fit" }).click();
  assert.deepEqual(await ticks(page), before);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the wheel zooms on the web, and a phone gets the graph too", async () => {
  const page = await h.open("/timeline/graph");
  await page.getByRole("button", { name: /^Born, / }).waitFor({ timeout: 15_000 });
  const before = await ticks(page);
  const box = await page.locator('[aria-label^="Timeline graph"]').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -600);
  await page.waitForTimeout(200);
  assert.notDeepEqual(await ticks(page), before);
  await page.close();
  const phone = await h.open("/timeline/graph", { viewport: PHONE });
  await phone.getByRole("button", { name: /^Born, / }).waitFor({ timeout: 15_000 });
  assert.deepEqual(phone.errors, []);
  await phone.close();
});
