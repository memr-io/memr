// The timeline's lane picker against the mock client (e2e/mock; dist-mock/): one chip per lane with events, shared by the list,
// the graph and the calendar, kept across a reload, worked by the keyboard, fitting a phone, and never offering a lane hidden
// in Settings.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { PHONE, start } from "./helpers.mjs";

let h;
before(async () => { h = await start("dist-mock"); });
after(async () => { await h?.close(); });

const picker = (page) => page.getByRole("group", { name: "Lanes shown" });
const chip = (page, name) => picker(page).getByRole("checkbox", { name });
const checked = async (page, name) => (await chip(page, name).getAttribute("aria-checked")) === "true";

test("a lane turned off leaves the list, the graph and the calendar, and stays off after a reload", async () => {
  const page = await h.open("/timeline");
  await chip(page, "Travel").waitFor({ timeout: 15_000 });
  // the lanes with events, in the namespace's order, all on
  assert.deepEqual(await picker(page).getByRole("checkbox").allInnerTexts(), ["Life", "Education", "Career", "Home", "Travel"]);
  for (const l of ["Life", "Education", "Career", "Home", "Travel"]) assert.ok(await checked(page, l), `${l} starts on`);
  assert.equal(await picker(page).getByRole("button", { name: "Show all lanes" }).count(), 0);
  await page.getByRole("link", { name: "Trip to Lisbon" }).waitFor();

  await chip(page, "Travel").click();
  await page.getByRole("link", { name: "Trip to Lisbon" }).waitFor({ state: "detached" });
  assert.equal(await checked(page, "Travel"), false);
  assert.ok(await page.getByRole("link", { name: "Moved to Raleigh" }).isVisible(), "the other lanes stay");

  // the calendar follows the same choice
  await page.getByRole("group", { name: "Timeline view" }).getByRole("button", { name: "Calendar" }).click();
  await page.waitForURL(/\/timeline\/calendar/);
  await page.goto(`${h.base}/timeline/calendar?m=2027-02&d=2027-02-10`);
  await page.getByRole("heading", { name: "February 2027" }).waitFor({ timeout: 15_000 });
  await chip(page, "Travel").waitFor();
  assert.equal(await checked(page, "Travel"), false, "kept across a reload");
  await page.getByRole("button", { name: /^Wednesday, February 10, 2027, nothing/ }).waitFor();
  await chip(page, "Travel").click();
  await page.getByRole("button", { name: /^Wednesday, February 10, 2027, 1 event: Trip to Lisbon/ }).waitFor();

  // and so does the graph
  await chip(page, "Career").click();
  await page.getByRole("group", { name: "Timeline view" }).getByRole("button", { name: "Graph" }).click();
  await page.waitForURL(/\/timeline\/graph/);
  await chip(page, "Career").waitFor();
  assert.equal(await checked(page, "Career"), false);
  assert.ok(await checked(page, "Travel"));
  await page.getByRole("button", { name: "Show all lanes" }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('[aria-label="Lanes shown"] [role="checkbox"]')].every((c) => c.getAttribute("aria-checked") === "true"));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("every lane can be hidden at once, to show just one", async () => {
  const page = await h.open("/timeline");
  await chip(page, "Travel").waitFor({ timeout: 15_000 });
  const every = (name) => picker(page).getByRole("button", { name });
  await every("Hide all lanes").click();
  await page.getByText("The lanes with events are hidden.").waitFor();
  assert.equal(await every("Hide all lanes").count(), 0, "nothing left to hide");
  await chip(page, "Travel").click();
  await page.getByRole("link", { name: "Trip to Lisbon" }).waitFor();
  assert.equal(await page.getByRole("link", { name: "Moved to Raleigh" }).count(), 0);
  await every("Hide all lanes").click();
  await page.getByRole("group", { name: "Timeline view" }).getByRole("button", { name: "Graph" }).click();
  await page.getByText("The lanes with events here are hidden.").waitFor();
  await every("Show all lanes").click();
  await page.getByRole("button", { name: /^First job, / }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the chips work from the keyboard", async () => {
  const page = await h.open("/timeline");
  await chip(page, "Home").waitFor({ timeout: 15_000 });
  await chip(page, "Home").focus();
  await page.keyboard.press("Space");
  await page.waitForFunction(() => document.querySelector('[aria-label="Home"][role="checkbox"]')?.getAttribute("aria-checked") === "false");
  await page.getByRole("link", { name: "Moved to Raleigh" }).waitFor({ state: "detached" });
  await page.keyboard.press("Enter");
  await page.getByRole("link", { name: "Moved to Raleigh" }).waitFor();
  assert.ok(await checked(page, "Home"));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("on a phone the chips wrap inside the screen", async () => {
  const page = await h.open("/timeline", { viewport: PHONE, mock: { events: [
    { id: "ev:band", lane: "band", title: "Joined a band", start: "2001-05-01" },
    { id: "ev:rel", lane: "relationship", title: "Met someone", start: "2005-05-01" },
    { id: "ev:other", lane: "other", title: "Something else", start: "2006-05-01" },
  ] } });
  await chip(page, "Travel").waitFor({ timeout: 15_000 });
  const boxes = await picker(page).getByRole("checkbox").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ left: r.left, right: r.right, top: r.top })));
  assert.ok(boxes.length >= 5);
  for (const b of boxes) assert.ok(b.left >= 0 && b.right <= 390, `a chip fits the screen: ${JSON.stringify(b)}`);
  assert.ok(new Set(boxes.map((b) => Math.round(b.top))).size > 1, "the row wraps");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a lane hidden in Settings is not offered, and its events stay out", async () => {
  const page = await h.open("/settings");
  const list = page.getByRole("list", { name: "Lanes" });
  await list.getByRole("listitem", { name: "Travel" }).getByRole("button", { name: "Hide" }).click({ timeout: 15_000 });
  await list.getByRole("listitem", { name: "Travel" }).getByRole("button", { name: "Show" }).waitFor();
  // in-app, so the mock keeps the change
  await page.evaluate(() => { history.pushState(null, "", "/timeline"); dispatchEvent(new PopStateEvent("popstate")); });
  await chip(page, "Home").waitFor({ timeout: 15_000 });
  assert.equal(await chip(page, "Travel").count(), 0);
  assert.equal(await page.getByRole("link", { name: "Trip to Lisbon" }).count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});
