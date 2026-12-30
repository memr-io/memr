// The journal against the mock client (e2e/mock; dist-mock/): its view, the box that adds to it, a day's entries in the calendar, "Make
// important", and Recent changes with a day's entries together.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { PHONE, start } from "./helpers.mjs";

let h;
before(async () => { h = await start("dist-mock"); });
after(async () => { await h?.close(); });

const T = { timeout: 15_000 };
const pad = (n) => String(n).padStart(2, "0");
const d = new Date();
const today = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const pool = { id: "ev:pool", lane: "life", title: "Took Daisy to the pool", start: today, importance: 0 };

for (const [name, viewport] of [["a wide screen", undefined], ["a phone", PHONE]]) {
  test(`the journal is a view of the timeline: add a line, make one important (${name})`, async () => {
    const page = await h.open("/timeline", { viewport, mock: { events: [pool, { ...pool, id: "ev:tacos", title: "Tacos for lunch" }] } });
    await page.getByText("Started at Acme").first().waitFor(T);
    assert.equal(await page.getByText(pool.title).count(), 0, "the list leaves the journal out");
    await page.getByRole("group", { name: "Timeline view" }).getByRole("button", { name: "Journal" }).click();
    await page.waitForURL(/\/timeline\/journal/);
    const list = page.getByRole("list", { name: "Journal, Today" });
    await list.getByRole("link", { name: pool.title }).waitFor(T);
    assert.equal(await page.getByText("Started at Acme").count(), 0, "only the journal");
    const box = page.getByRole("textbox", { name: "What happened" });
    await box.fill("Fixed the gate");
    await box.press("Enter");
    await list.getByRole("link", { name: "Fixed the gate" }).waitFor(T);
    assert.equal(await box.inputValue(), "", "the box is ready for the next one");
    await list.getByRole("button", { name: `Make ${pool.title} important` }).click();
    await list.getByRole("link", { name: pool.title }).waitFor({ state: "detached" });
    await page.getByRole("group", { name: "Timeline view" }).getByRole("button", { name: "List" }).click();
    await page.getByRole("link", { name: pool.title }).waitFor(T);
    assert.equal(await page.getByText("Tacos for lunch").count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "nothing wider than the screen");
    assert.deepEqual(page.errors, []);
    await page.close();
  });
}

test("the calendar lists a day's journal under it, not in the grid, and adds to the picked day; a day to come has no box", async () => {
  const page = await h.open("/timeline/calendar?m=2014-03&d=2014-03-01", { mock: { events: [{ ...pool, start: "2014-03-01" }] } });
  await page.getByRole("button", { name: /^Saturday, March 1, 2014, 1 event: Moved to Raleigh$/ }).waitFor(T);
  const list = page.getByRole("list", { name: "Journal, Saturday, March 1, 2014" });
  await list.getByRole("link", { name: pool.title }).waitFor();
  await page.getByRole("textbox", { name: "What happened" }).fill("Unpacked the kitchen");
  await page.getByRole("button", { name: "Add to the journal" }).click();
  await list.getByRole("link", { name: "Unpacked the kitchen" }).waitFor(T);
  await page.goto(`${h.base}/timeline/calendar?d=${d.getFullYear() + 1}-02-10`);
  await page.getByRole("list", { name: /^Events on / }).waitFor(T);
  assert.equal(await page.getByRole("textbox", { name: "What happened" }).count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("Recent changes puts a day's new journal entries in one line that opens", async () => {
  const at = new Date().toISOString();
  const c = (change, title, journal) => ({ change, at, actor: "you", reason: null, reverted: false, entries: [{ id: `ev:${change}`, action: "create", title, ...(journal ? { journal } : {}) }] });
  const page = await h.open("/changes", { mock: { changes: [c(3, "Fed the cat", true), c(2, "Moved house"), c(1, "Mowed the lawn", true)] } });
  const line = page.getByRole("button", { name: /^Added 2 journal entries/ });
  await line.waitFor(T);
  await page.getByRole("link", { name: "Moved house" }).waitFor();
  assert.equal(await page.getByText("Fed the cat").count(), 0);
  await line.click();
  await page.getByRole("link", { name: "Fed the cat" }).waitFor();
  await page.getByRole("link", { name: "Mowed the lawn" }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the journal's form, like a note's: from the box with what was typed, for another day, with details", async () => {
  for (const viewport of [undefined, PHONE]) {
    const page = await h.open("/timeline/journal", { viewport });
    await page.getByRole("textbox", { name: "What happened" }).fill("Dinner at the lake", T);
    await page.getByRole("button", { name: "Add details or pick another day" }).click();
    // a dialog, or a page of its own on a phone
    if (viewport) await page.getByRole("heading", { name: "New journal entry" }).waitFor();
    const form = viewport ? page : page.getByRole("dialog", { name: "New journal entry" });
    const field = (name) => form.getByRole("textbox", { name }).filter({ visible: true });
    assert.equal(await field("What happened").inputValue(), "Dinner at the lake");
    const y = new Date(Date.now() - 3 * 864e5), before = `${y.getFullYear()}-${pad(y.getMonth() + 1)}-${pad(y.getDate())}`;
    assert.equal(await field("Day").inputValue(), today);
    await field("Day").fill(before);
    await field("Details").fill("The grill gave out halfway.");
    await form.getByRole("button", { name: viewport ? "Add" : "Create", exact: true }).filter({ visible: true }).click();
    if (!viewport) await form.waitFor({ state: "detached" });
    await page.getByRole("link", { name: /^Dinner at the lake/ }).waitFor(T);
    await page.getByText("The grill gave out halfway.").waitFor(T); // the list shows the details too
    assert.equal(await page.getByRole("textbox", { name: "What happened" }).filter({ visible: true }).inputValue(), "", "the box is empty again");
    await page.getByRole("link", { name: /^Dinner at the lake/ }).click();
    await page.getByRole("heading", { name: "Dinner at the lake", level: 2 }).waitFor(T);
    await page.getByText("The grill gave out halfway.").filter({ visible: true }).first().waitFor(T);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

test("New note offers a journal entry, and opens it", async () => {
  const page = await h.open("/notes");
  await page.getByRole("button", { name: "New note" }).click(T);
  const form = page.getByRole("dialog", { name: "New note" });
  await form.getByRole("combobox", { name: "Type" }).selectOption("journal");
  await form.getByRole("textbox", { name: "What happened" }).fill("Fixed the gate");
  assert.equal(await form.getByRole("textbox", { name: "Day" }).inputValue(), today);
  await form.getByRole("button", { name: "Create" }).click();
  await page.getByRole("heading", { name: "Fixed the gate", level: 2 }).waitFor(T);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a long entry shows whole in the journal, and the box grows with what is typed", async () => {
  const long = "Ran errands for the last of the presents, then drove over to pick up the watch, which took far longer than it should have because of the traffic.";
  const page = await h.open("/timeline/journal", { viewport: PHONE, mock: { events: [{ ...pool, title: "Ran errands for the last of the presents, then drove over to pick up…", detail: long }] } });
  await page.getByRole("link", { name: long }).waitFor(T);
  const box = page.getByRole("textbox", { name: "What happened" });
  const one = (await box.boundingBox()).height;
  await box.fill(long);
  await page.waitForFunction((h) => document.querySelector('textarea[aria-label="What happened"]').getBoundingClientRect().height > h * 2, one);
  await box.press("Enter");
  await page.waitForFunction((h) => { const b = document.querySelector('textarea[aria-label="What happened"]'); return b.value === "" && b === document.activeElement && b.getBoundingClientRect().height < h + 4; }, one);
  assert.deepEqual(page.errors, []);
  await page.close();
});
