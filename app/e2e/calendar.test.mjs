// The timeline calendar against the mock client (e2e/mock; dist-mock/): a month with its events, a picked day, the keys, phones.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { PHONE, start } from "./helpers.mjs";

let h;
before(async () => { h = await start("dist-mock"); });
after(async () => { await h?.close(); });

const day = (page, name) => page.getByRole("button", { name: new RegExp(`^${name}`) });

test("the calendar is a view of the timeline: a month, its events on their days, and a picked day's list", async () => {
  const page = await h.open("/timeline");
  await page.getByRole("group", { name: "Timeline view" }).getByRole("button", { name: "Calendar" }).click({ timeout: 15_000 });
  await page.waitForURL(/\/timeline\/calendar/);
  // this month, today picked and marked
  const today = page.locator('[aria-current="date"]');
  await today.waitFor();
  assert.equal(await today.getAttribute("aria-pressed"), "true");
  // Next month and back; a month with an event in the fixture
  await page.goto(`${h.base}/timeline/calendar?m=2027-02`);
  const trip = day(page, "Wednesday, February 10, 2027, 1 event: Trip to Lisbon");
  await trip.waitFor({ timeout: 15_000 });
  assert.ok(await trip.getByText("Trip to Lisbon").isVisible(), "a wide screen shows the title on its day");
  await page.getByRole("heading", { name: "February 2027" }).waitFor();
  await page.getByRole("button", { name: "Next month" }).click();
  await page.getByRole("heading", { name: "March 2027" }).waitFor();
  await page.getByRole("button", { name: "Previous month" }).click();
  await page.getByRole("heading", { name: "February 2027" }).waitFor();
  await trip.click();
  await page.waitForURL(/d=2027-02-10/);
  await page.getByRole("list", { name: /Events on Wednesday, February 10, 2027/ }).getByRole("link", { name: "Trip to Lisbon" }).click();
  await page.getByRole("heading", { name: "Trip to Lisbon", level: 2 }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("arrow keys move the picked day, across months too, and focus follows", async () => {
  const page = await h.open("/timeline/calendar?m=2026-05&d=2026-05-01");
  const may1 = day(page, "Friday, May 1, 2026, 1 event: Started at Acme");
  await may1.waitFor({ timeout: 15_000 });
  await may1.focus();
  await page.keyboard.press("ArrowRight");
  await page.waitForURL(/d=2026-05-02/);
  assert.match(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? ""), /^Saturday, May 2, 2026/);
  await page.keyboard.press("ArrowUp"); // a week back: April
  await page.waitForURL(/m=2026-04.*d=2026-04-25|d=2026-04-25.*m=2026-04/);
  await page.getByRole("heading", { name: "April 2026" }).waitFor();
  // only the picked day is in the Tab order
  assert.equal(await page.locator('[data-day][tabindex="0"]').count(), 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("on a phone a day shows dots, and tapping it lists its events; Add event starts on the picked day", async () => {
  const page = await h.open("/timeline/calendar?m=2014-03", { viewport: PHONE });
  const move = day(page, "Saturday, March 1, 2014, 1 event: Moved to Raleigh");
  await move.waitFor({ timeout: 15_000 });
  assert.equal(await move.getByText("Moved to Raleigh").count(), 0, "no titles on a phone");
  await move.click();
  await page.getByRole("list", { name: /Events on Saturday, March 1, 2014/ }).getByRole("link", { name: /^Moved to Raleigh/ }).waitFor();
  await page.getByRole("button", { name: "Add event" }).click();
  await page.waitForURL(/\/event\/new\?start=2014-03-01/);
  await page.getByRole("heading", { name: "New event" }).waitFor();
  assert.ok(await page.locator('input[value="2014-03-01"]').count(), "the start is filled in");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("today shows events still going on, with a dashed lane line", async () => {
  const page0 = await h.open("/timeline/calendar");
  const today = await page0.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; });
  await page0.close();
  const shift = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const page = await h.open("/timeline/calendar", { mock: { events: [
    { id: "ev:sabbatical", lane: "career", title: "Sabbatical", start: shift(today, -200), end: shift(today, 200) },
    { id: "ev:renovation", lane: "home", title: "Kitchen renovation", start: shift(today, -3), ongoing: true },
  ] } });
  const cell = page.locator('[aria-current="date"]');
  await cell.waitFor({ timeout: 15_000 });
  // under what happened that day and its journal box, so a job held for years does not push them down
  const goingOn = page.getByRole("list", { name: /^Going on, / });
  await goingOn.getByRole("link", { name: "Sabbatical" }).waitFor();
  assert.ok((await page.getByRole("textbox", { name: "What happened" }).boundingBox()).y < (await goingOn.boundingBox()).y);
  const label = await cell.getAttribute("aria-label");
  assert.match(label, /Sabbatical/);
  assert.match(label, /Kitchen renovation/);
  const line = cell.getByText(/Sabbatical \(ongoing\)/);
  assert.ok(await line.isVisible(), "the title says it is ongoing");
  assert.equal(await line.evaluate((el) => getComputedStyle(el).borderLeftStyle), "dashed");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a work ticket is listed on the days it had activity, and shows its log in place", async () => {
  const page0 = await h.open("/timeline/calendar");
  const today = await page0.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; });
  await page0.close();
  const shift = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const ticket = { id: "todo:fix-login", kind: "todo", lane: "career", title: "Fix the login page", start: shift(today, -2), ongoing: true,
    todo_status: "in_progress", activity: [shift(today, -2), today], log_id: "note:acme-log" };
  const page = await h.open(`/timeline/calendar?d=${shift(today, -1)}`, { mock: { events: [ticket] } });
  await page.getByRole("list", { name: /^Events on / }).getByText("Nothing on this day.").waitFor({ timeout: 15_000 });
  await page.goto(`${h.base}/timeline/calendar?d=${today}`);
  const list = page.getByRole("list", { name: /^Events on / });
  const link = list.getByRole("link", { name: "Fix the login page" });
  await link.waitFor({ timeout: 15_000 });
  assert.match(decodeURIComponent(await link.getAttribute("href")), /\/entry\/todo:fix-login$/);
  assert.ok(await list.getByText(/to-do, in progress/).isVisible());
  await list.getByRole("button", { name: "Show the log of Fix the login page" }).click();
  await list.getByRole("region", { name: "Log" }).getByText(/Rate limits shipped/).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});
