// The timeline list, search and recent changes, against the fixture-backed mock client (e2e/mock; dist-mock/).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { start, PHONE } from "./helpers.mjs";

let h;
before(async () => { h = await start("dist-mock"); });
after(async () => { await h?.close(); });

const years = (page) => page.getByRole("heading", { level: 3 }).allInnerTexts();

test("the timeline lists events by year, newest first, with what is coming up on top", async () => {
  const page = await h.open("/timeline");
  await page.getByRole("heading", { name: /Coming up/i }).waitFor({ timeout: 15_000 });
  assert.ok(await page.getByRole("link", { name: "Trip to Lisbon" }).isVisible(), "a planned event is under Coming up");
  const order = (await years(page)).map((s) => s.trim().toUpperCase());
  assert.deepEqual(order, ["COMING UP", "2026", "2014", "2009", "1993", "1987"]);
  await page.getByRole("button", { name: /Newest first/ }).click();
  await page.waitForURL(/order=oldest/);
  await page.getByRole("button", { name: /Oldest first/ }).waitFor();
  assert.deepEqual((await years(page)).map((s) => s.trim().toUpperCase()), ["COMING UP", "1987", "1993", "2009", "2014", "2026"]);
  await page.getByRole("link", { name: "Moved to Raleigh" }).click();
  await page.getByRole("heading", { name: "Moved to Raleigh", level: 2 }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("search from the header lists matching entries and opens one", async () => {
  const page = await h.open("/todos", { viewport: PHONE });
  const box = page.getByLabel("Search events, people and places");
  await box.waitFor({ timeout: 15_000 });
  await box.fill("beta");
  await box.press("Enter");
  await page.waitForURL(/\/search\?q=beta/);
  await page.getByRole("heading", { name: "Search: beta" }).waitFor();
  await page.getByText(/^\d+ match(es)?$/).waitFor();
  await page.getByText("What testers said, sorted.").waitFor(); // a hit's summary line
  await page.getByRole("link", { name: "Line up 10 beta testers" }).click();
  await page.getByRole("heading", { name: "Line up 10 beta testers", level: 2 }).waitFor();
  await page.close();
});

test("recent changes says when there are none", async () => {
  const page = await h.open("/changes");
  await page.getByText("Nothing yet.").waitFor({ timeout: 15_000 });
  assert.ok(await page.getByText(/any change can be undone/).isVisible());
  await page.close();
});
