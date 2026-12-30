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
  const page = await h.open("/todos");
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

test("on a phone search is a page of its own: it lists as one types, Back from a hit has the words, and a new search is empty", async () => {
  const page = await h.open("/todos", { viewport: PHONE });
  await page.getByRole("button", { name: "Search", exact: true }).click({ timeout: 15_000 });
  const box = page.getByLabel("Search events, people and places");
  await box.fill("beta");
  await page.getByRole("link", { name: /^Beta program/ }).click();
  await page.getByRole("heading", { name: "Beta program", level: 2 }).waitFor();
  await page.getByRole("button", { name: "Back", exact: true }).filter({ visible: true }).click();
  await page.getByRole("link", { name: /^Beta program/ }).waitFor();
  assert.equal(await box.inputValue(), "beta");
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("heading", { name: "To-dos" }).waitFor();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  assert.equal(await box.inputValue(), "");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a search hit shows the words around what matched, and Back from it goes to the search", async () => {
  const page = await h.open("/notes/project:acme", {});
  await page.getByRole("heading", { name: "Acme Notes", level: 2 }).waitFor({ timeout: 15_000 });
  const box = page.getByLabel("Search events, people and places");
  await box.fill("beta");
  await box.press("Enter");
  await page.getByRole("heading", { name: "Search: beta" }).waitFor();
  const hit = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: "Beta program", exact: true }) });
  await hit.getByText("Running the private beta.").waitFor(); // its text, not its summary
  assert.equal(await hit.getByText("beta", { exact: true }).evaluate((el) => getComputedStyle(el).fontWeight), "600", "the word searched for stands out");
  await page.getByRole("link", { name: "Beta program", exact: true }).click();
  await page.getByRole("heading", { name: "Beta program", level: 2 }).waitFor();
  // Back is the search, not the note opened before it (Notes keeps a history of its own)
  await page.getByRole("button", { name: /Back/ }).click();
  await page.getByRole("heading", { name: "Search: beta" }).waitFor();
  await page.getByRole("button", { name: /Back/ }).click();
  await page.getByRole("heading", { name: "Acme Notes", level: 2 }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("recent changes says when there are none", async () => {
  const page = await h.open("/changes");
  await page.getByText("Nothing yet.").waitFor({ timeout: 15_000 });
  assert.ok(await page.getByText(/any change can be undone/).isVisible());
  await page.close();
});

test("coming up is faded and runs newest first, as the years below do", async () => {
  const page = await h.open("/timeline", { mock: { events: [{ id: "ev:conference", lane: "career", title: "Conference in Oslo", start: "2027-06-02" }] } });
  const soon = page.getByRole("list", { name: "Coming up" });
  await soon.waitFor({ timeout: 15_000 });
  assert.deepEqual(await soon.getByRole("link").allInnerTexts(), ["Conference in Oslo", "Trip to Lisbon"]);
  const opacity = await soon.evaluate((el) => Number(getComputedStyle(el).opacity));
  assert.ok(opacity > 0.5 && opacity < 1, `faded, not hidden: ${opacity}`);
  await page.getByRole("button", { name: /Newest first/ }).click();
  await page.waitForURL(/order=oldest/);
  await page.getByRole("button", { name: /Oldest first/ }).waitFor();
  assert.deepEqual(await soon.getByRole("link").allInnerTexts(), ["Trip to Lisbon", "Conference in Oslo"]);
  await page.close();
});

test("an event opened from the timeline has a Back to it, scrolled where it was", async () => {
  // enough events that the list scrolls
  const events = Array.from({ length: 60 }, (_, i) => ({ id: `ev:filler-${i}`, lane: "life", title: `Filler ${i}`, start: `20${String(10 + (i % 15)).padStart(2, "0")}-0${1 + (i % 9)}-1${i % 10}` }));
  const page = await h.open("/timeline", { mock: { events } });
  const target = page.getByRole("link", { name: "Moved to Raleigh" });
  await target.waitFor({ timeout: 15_000 });
  await target.scrollIntoViewIfNeeded();
  const scroller = () => page.evaluate(() => Math.max(...[...document.querySelectorAll("*")].filter((el) => el.scrollHeight > el.clientHeight + 10 && getComputedStyle(el).overflowY !== "visible").map((el) => el.scrollTop)));
  const before = await scroller();
  assert.ok(before > 100, `the list is scrolled (${before})`);
  await target.click();
  await page.getByRole("heading", { name: "Moved to Raleigh", level: 2 }).waitFor();
  await page.getByRole("button", { name: /Back/ }).click();
  await page.getByRole("heading", { name: "Timeline", level: 2 }).waitFor();
  await target.waitFor();
  assert.ok(await target.isVisible(), "back where it was: the event is still in view");
  assert.ok(Math.abs((await scroller()) - before) < 40, `scroll kept: ${before} then ${await scroller()}`);
  assert.deepEqual(page.errors, []);
  await page.close();
});
