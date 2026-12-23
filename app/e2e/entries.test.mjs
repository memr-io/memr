// Event and entry pages, and markdown, against the fixture-backed mock client (e2e/mock; dist-mock/).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { start } from "./helpers.mjs";

let h;
before(async () => { h = await start("dist-mock"); });
after(async () => { await h?.close(); });

test("a page's write-up is drawn as markdown, not shown as source", async () => {
  const page = await h.open("/notes/project%3Aacme");
  await page.getByRole("heading", { name: "Acme Notes", level: 2 }).waitFor({ timeout: 15_000 });
  const body = await page.innerText("main, body");
  assert.ok(body.includes("Pages:"), "bold text is there");
  assert.ok(!body.includes("**Pages:**"), "without its asterisks");
  assert.ok(!body.includes("[[Launch]]"), "a wikilink shows its label, not its brackets");
  // Its rules are a list.
  assert.ok(await page.getByRole("listitem").filter({ hasText: "Run the tests before every release." }).first().isVisible());
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a page lists what mentions it", async () => {
  const page = await h.open("/notes/project%3Alaunch");
  await page.getByRole("heading", { name: /Mentioned in/ }).waitFor({ timeout: 15_000 });
  await page.getByRole("link", { name: "Acme Notes" }).last().click();
  await page.getByRole("heading", { name: "Acme Notes", level: 2 }).waitFor();
  await page.close();
});

test("a to-do shows where it sits and its chain, and can be marked done", async () => {
  const page = await h.open("/todos");
  await page.getByRole("link", { name: "Line up 10 beta testers" }).first().click();
  await page.waitForURL(/\/entry\/todo(%3A|:)beta-list$/);
  await page.getByRole("heading", { name: "Line up 10 beta testers", level: 2 }).waitFor();
  const trail = page.getByRole("navigation", { name: "Where this is" });
  assert.ok(await trail.getByRole("link", { name: "Launch" }).isVisible());
  await page.getByRole("heading", { name: /Unlocks/ }).waitFor();
  assert.ok(await page.getByRole("link", { name: "Run the beta with 10 testers for 4 weeks" }).isVisible());
  await page.getByText("Open · for Sam · due 2026-12-01").waitFor();
  await page.getByRole("button", { name: "Mark done" }).click();
  await page.getByText("Done · for Sam · due 2026-12-01").waitFor();
  await page.getByRole("button", { name: "Reopen" }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a to-do that waits on another says what to finish first", async () => {
  const page = await h.open("/entry/todo%3Apaint");
  await page.getByRole("heading", { name: /Needs first, in order/ }).waitFor({ timeout: 15_000 });
  assert.ok(await page.getByRole("link", { name: "Hang drywall" }).isVisible());
  assert.ok(await page.getByText("Step 2: 1 to finish first.").isVisible());
  await page.close();
});

test("a page asked for as an entry opens as a page", async () => {
  const page = await h.open("/entry/project%3Abacklog");
  await page.waitForURL(/\/notes\/project(%3A|:)backlog$/, { timeout: 15_000 });
  await page.getByRole("heading", { name: "Backlog", level: 2 }).waitFor();
  await page.close();
});

test("an event shows its lane, dates and tasks", async () => {
  const page = await h.open("/event/ev%3Amove");
  await page.getByRole("heading", { name: "Moved to Raleigh", level: 2 }).waitFor({ timeout: 15_000 });
  assert.ok(await page.getByText(/Homes?$/).isVisible(), "the lane's label");
  assert.ok(await page.getByText("2014-03-01").isVisible());
  assert.ok(await page.getByText("No tasks yet.").isVisible());
  // the extra lines a deployment adds, with the reader's locale and a credit that links out
  await page.getByText(/^Extra line \(.+\)$/).waitFor({ timeout: 15_000 });
  assert.match(await page.getByText(/^Extra line/).innerText(), /\(en-US\)/);
  const credit = page.getByRole("link", { name: "Credit here" });
  assert.equal(await credit.getAttribute("href"), "https://example.org/");
  await page.getByLabel("Task", { exact: true }).fill("Find the lease");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Task added" }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an entry or event that does not exist says so", async () => {
  let page = await h.open("/entry/todo%3Agone");
  await page.getByText("This entry no longer exists.").waitFor({ timeout: 15_000 });
  await page.close();
  page = await h.open("/event/ev%3Agone");
  await page.getByText("This event no longer exists.").waitFor({ timeout: 15_000 });
  await page.close();
});

test("an event with no extra lines shows no extra slot", async () => {
  const page = await h.open("/event/ev%3Aschool");
  await page.getByRole("heading", { level: 2 }).waitFor({ timeout: 15_000 });
  await page.waitForTimeout(500);
  assert.equal(await page.getByLabel("More about this event").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an entry's page shows a deployment's extra lines and carries out its actions", async () => {
  const page = await h.open("/entry/todo%3Abeta-list");
  await page.getByText(/^Extra entry line \(.+\)$/).waitFor({ timeout: 15_000 });
  assert.equal(await page.getByRole("link", { name: "Entry credit" }).getAttribute("href"), "https://example.org/entry");
  // a refused action says why, in the deployment's words
  await page.getByLabel("A name").fill("nothing");
  await page.getByRole("button", { name: "Look up" }).click();
  await page.getByRole("alert").filter({ hasText: 'Nothing called "nothing".' }).waitFor();
  // an action's answer may offer a choice; picking one answers with a note and new lines
  await page.getByLabel("A name").fill("town");
  await page.getByLabel("A name").press("Enter");
  await page.getByRole("button", { name: "Use town two" }).click();
  await page.getByRole("status").filter({ hasText: "Now town-2." }).waitFor();
  assert.ok(await page.getByText("Picked town-2").isVisible());
  assert.equal(await page.getByRole("button", { name: "Use town one" }).count(), 0, "the choice is gone");
  assert.equal(await page.getByRole("alert").count(), 0, "the earlier refusal is gone");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an entry with no extras shows no extra slot", async () => {
  const page = await h.open("/entry/todo%3Apaint");
  await page.getByRole("heading", { level: 2 }).first().waitFor({ timeout: 15_000 });
  await page.waitForTimeout(500);
  assert.equal(await page.getByLabel("More about this", { exact: true }).count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a field offers the deployment's suggestions as the person types; picking one carries out its action", async () => {
  const page = await h.open("/entry/todo%3Abeta-list");
  const field = page.getByRole("combobox", { name: "A name" });
  await field.waitFor({ timeout: 15_000 });
  const options = page.getByRole("listbox", { name: "Suggestions for A name" }).getByRole("option");
  // too short: nothing is asked
  await field.pressSequentially("Po");
  await page.waitForTimeout(600);
  assert.equal(await options.count(), 0);
  assert.deepEqual(await page.evaluate(() => window.__suggestAsked), [], "nothing asked under three characters");
  // typing on asks once, after a pause, with no button pressed
  await field.pressSequentially("rtl", { delay: 30 });
  await options.first().waitFor();
  assert.deepEqual(await options.allInnerTexts(), ["Portl town 1", "Portl town 2", "Portl town 3"]);
  assert.deepEqual(await page.evaluate(() => window.__suggestAsked), ["Portl"], "one ask for the whole burst of typing");
  // the keyboard moves through them and Enter picks
  await field.press("ArrowDown");
  await field.press("ArrowDown");
  assert.equal(await options.nth(1).getAttribute("aria-selected"), "true");
  await field.press("Enter");
  await page.getByRole("status").filter({ hasText: "Now Portl-2." }).waitFor();
  // a click picks too
  await field.pressSequentially("Bath");
  await options.nth(2).click();
  await page.getByRole("status").filter({ hasText: "Now Bath-3." }).waitFor();
  await field.pressSequentially("Bat");
  await options.first().waitFor();
  await field.press("Escape");
  assert.equal(await options.count(), 0, "Escape closes the list");
  await field.fill("");
  // with no suggestion picked, Enter sends what was typed (the action's own answer)
  await field.pressSequentially("zzz top");
  await page.waitForTimeout(600);
  assert.equal(await options.count(), 0, "none to offer: a plain field");
  await field.press("Enter");
  await page.getByRole("button", { name: "Use zzz top one" }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the events of a person, place or org, and those inside an event, turn newest first, and each list remembers", async () => {
  const at = { links: [{ entity_id: "place:lisbon", role: "place" }] };
  const page = await h.open("/entry/place%3Alisbon", { mock: { notes: [{ id: "place:lisbon", kind: "place", name: "Lisbon" }], events: [
    { id: "ev:summer", title: "Summer trip", start: "2019-07-01", ...at },
    { id: "ev:visit", title: "Second visit", start: "2023-03-04", ...at },
    { id: "ev:someday", title: "Someday", start: null, ...at },
    { id: "ev:out", title: "Flight out", start: "2019-07-01", parent_id: "ev:summer" },
    { id: "ev:back", title: "Flight back", start: "2019-07-09", parent_id: "ev:summer" },
  ] } });
  const titles = (list) => page.getByRole("list", { name: list }).getByRole("link").allInnerTexts();
  await page.getByRole("heading", { name: "On the timeline" }).waitFor({ timeout: 15_000 });
  assert.deepEqual(await titles("On the timeline"), ["Summer trip", "Second visit", "Someday"]);
  await page.getByRole("button", { name: /Oldest first/ }).click();
  await page.getByRole("button", { name: /Newest first/ }).waitFor();
  assert.deepEqual(await titles("On the timeline"), ["Second visit", "Summer trip", "Someday"], "no date stays last");
  await page.reload();
  await page.getByRole("button", { name: /Newest first/ }).waitFor({ timeout: 15_000 });
  assert.deepEqual(await titles("On the timeline"), ["Second visit", "Summer trip", "Someday"], "kept after a reload");
  await page.getByRole("link", { name: "Summer trip" }).click();
  await page.getByRole("heading", { name: "Inside this" }).waitFor();
  assert.deepEqual(await titles("Inside this"), ["Flight out", "Flight back"], "the other kind of list keeps its own order");
  assert.deepEqual(page.errors, []);
  await page.close();
});
