// The event and entry editors, against the fixture-backed mock client (e2e/mock; dist-mock/).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { PHONE, start } from "./helpers.mjs";

let h;
before(async () => { h = await start("dist-mock"); });
after(async () => { await h?.close(); });

test("an event is added from the timeline, with a date typed as digits and a new place linked", async () => {
  const page = await h.open("/timeline");
  await page.getByRole("button", { name: "Add event" }).click({ timeout: 15_000 });
  await page.getByRole("heading", { name: "New event", level: 2 }).waitFor();
  // Checks run before anything is sent.
  await page.getByRole("button", { name: "Add to timeline" }).click();
  await page.getByRole("alert").getByText("A title is needed.").waitFor();
  await page.getByLabel("Title", { exact: true }).fill("Moved to Durham");
  await page.getByLabel("Start", { exact: true }).pressSequentially("20190704", { delay: 40 }); // at a person's pace: the page may scroll meanwhile (Screen.tsx), and the field must keep the typing
  assert.equal(await page.getByLabel("Start", { exact: true }).inputValue(), "2019-07-04");
  // a date that arrives all at once (pasted, autofilled) is laid out too
  await page.getByLabel("Start", { exact: true }).fill("20190704");
  assert.equal(await page.getByLabel("Start", { exact: true }).inputValue(), "2019-07-04");
  await page.getByLabel("Lane", { exact: true }).selectOption("home");
  // the browser's own <select>, in the app's font rather than the default serif, at the size of every field (16px, so an
  // iPhone does not zoom the page in when it is tapped)
  const font = await page.getByLabel("Lane", { exact: true }).evaluate((s) => [getComputedStyle(s).fontFamily, getComputedStyle(s).fontSize]);
  assert.ok(!/Times/.test(font[0]) && font[1] === "16px", `the lane list's font: ${font}`);
  await page.getByLabel("Search people, places, orgs").fill("Durham");
  await page.getByRole("menuitem", { name: /Create new place “Durham”/ }).click();
  await page.getByRole("listitem").filter({ hasText: "Durham" }).getByText("new").waitFor();
  await page.getByLabel("Detail", { exact: true }).fill("A **big** move.");
  await page.getByRole("button", { name: "Add to timeline" }).click();
  await page.waitForURL(/\/event\/ev(%3A|:)moved-to-durham$/);
  await page.getByRole("heading", { name: "Moved to Durham", level: 2 }).waitFor();
  // visible: the timeline it was added from stays mounted (hidden) under the event, and lists the date too
  await page.getByText("2019-07-04").filter({ visible: true }).first().waitFor();
  assert.ok(await page.getByRole("link", { name: "Durham" }).isVisible(), "the new place is linked");
  assert.ok(!(await page.innerText("body")).includes("**big**"), "the detail is drawn as markdown");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the place field offers the deployment's suggestions after the person's own places: picking one adds it filled in, once", async () => {
  const page = await h.open("/timeline");
  const add = async (title) => {
    await page.getByRole("button", { name: "Add event" }).click({ timeout: 15_000 });
    await page.getByRole("heading", { name: "New event", level: 2 }).waitFor();
    await page.getByLabel("Title", { exact: true }).fill(title);
    await page.getByLabel("Search people, places, orgs").pressSequentially("Portl", { delay: 30 });
  };
  await add("Moved to Portland");
  const menu = page.getByRole("menu", { name: "Matches" });
  await menu.getByRole("menuitem", { name: /Portland, Oregon/ }).waitFor();
  assert.deepEqual(await menu.getByRole("menuitem").allInnerTexts(), ["place  Portland, Oregon  add", "place  Portland, Maine  add", "Create new place “Portl”"]);
  await page.getByRole("link", { name: "Suggested by the deployment" }).waitFor();
  await menu.getByRole("menuitem", { name: /Portland, Oregon/ }).click();
  await page.getByRole("listitem").filter({ hasText: "Portland, Oregon" }).getByText("new").waitFor();
  assert.equal(await page.getByRole("link", { name: "Suggested by the deployment" }).count(), 0, "the credit goes with the suggestions");
  await page.getByRole("button", { name: "Add to timeline" }).click();
  await page.waitForURL(/\/event\/ev(%3A|:)moved-to-portland$/);
  await page.getByRole("link", { name: "Portland, Oregon" }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.__filled), [["place:portland-oregon", "Portland, Oregon"]], "added, then filled in by its action");
  // the next time it is one of the person's places: listed once, and linked, not added again
  await page.goBack(); // to the timeline, in the same page (a reload would start the sample data over)
  await add("Back to Portland");
  await menu.getByRole("menuitem", { name: /Portland, Maine/ }).waitFor();
  assert.deepEqual(await menu.getByRole("menuitem").allInnerTexts(), ["place  Portland, Oregon", "place  Portland, Maine  add", "Create new place “Portl”"]);
  await menu.getByRole("menuitem", { name: /Portland, Oregon/ }).click();
  const chip = page.getByRole("listitem").filter({ hasText: "Portland, Oregon" });
  await chip.waitFor();
  assert.equal(await chip.getByText("new").count(), 0);
  const addsBefore = await page.evaluate(() => window.__mock.calls.filter(([n]) => n === "addEntity").length);
  await page.getByRole("button", { name: "Add to timeline" }).click();
  await page.waitForURL(/\/event\/ev(%3A|:)back-to-portland$/);
  assert.equal(await page.evaluate(() => window.__mock.calls.filter(([n]) => n === "addEntity").length), addsBefore, "nothing added");
  assert.equal((await page.evaluate(() => window.__filled)).length, 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an event's edit sends only what changed, and the page shows it", async () => {
  const page = await h.open("/event/ev%3Amove");
  await page.getByRole("button", { name: "Edit" }).click({ timeout: 15_000 });
  await page.getByRole("heading", { name: "Edit: Moved to Raleigh", level: 2 }).waitFor();
  assert.equal(await page.getByLabel("Start", { exact: true }).inputValue(), "2014-03-01");
  await page.getByLabel("Title", { exact: true }).fill("Moved to Raleigh, NC");
  await page.getByRole("button", { name: "Save" }).click();
  await page.waitForURL(/\/event\/ev(%3A|:)move$/);
  await page.getByRole("heading", { name: "Moved to Raleigh, NC", level: 2 }).waitFor();
  const sent = await page.evaluate(() => window.__mock.calls.filter(([n]) => n === "editEvent").length);
  assert.equal(sent, 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("two spans need both ends, and still going belongs to the last", async () => {
  const page = await h.open("/event/new");
  await page.getByLabel("Title", { exact: true }).fill("The band", { timeout: 15_000 });
  await page.getByLabel("Start", { exact: true }).fill("2001");
  await page.getByRole("button", { name: "Add another span" }).click();
  await page.getByLabel("Span 2 start", { exact: true }).fill("2010");
  await page.getByRole("checkbox", { name: "Still going" }).click();
  assert.equal(await page.getByLabel("Span 2 end", { exact: true }).isEditable(), false);
  await page.getByRole("button", { name: "Add to timeline" }).click();
  await page.getByRole("alert").getByText("Span 1 needs an end date (only the last can be still going).").waitFor();
  await page.getByLabel("Span 1 end", { exact: true }).fill("2004");
  await page.getByRole("button", { name: "Add to timeline" }).click();
  await page.waitForURL(/\/event\/ev(%3A|:)the-band$/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the markdown editor's toolbar wraps the selection, and Enter carries a list on", async () => {
  const page = await h.open("/event/new");
  const box = page.getByLabel("Detail", { exact: true });
  await box.fill("hello", { timeout: 15_000 });
  await box.selectText();
  await page.getByRole("button", { name: "Bold" }).click();
  assert.equal(await box.inputValue(), "**hello**");
  await box.fill("one");
  await page.getByRole("button", { name: "Bulleted list" }).click();
  assert.equal(await box.inputValue(), "- one");
  await box.press("End");
  await box.press("Enter");
  await box.pressSequentially("two");
  assert.equal(await box.inputValue(), "- one\n- two");
  await page.getByRole("button", { name: "Preview" }).click();
  await page.getByLabel("Detail preview").getByRole("listitem").filter({ hasText: "two" }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a to-do is edited: name, status, assignee and tags, on a phone", async () => {
  const page = await h.open("/entry/todo%3Abeta-list", { viewport: PHONE });
  await page.getByRole("button", { name: "Edit" }).click({ timeout: 15_000 });
  await page.getByRole("heading", { name: /Edit todo: Line up 10 beta testers/ }).waitFor();
  await page.getByLabel("Name", { exact: true }).fill("Line up 12 beta testers");
  await page.getByLabel("Status", { exact: true }).selectOption("done");
  await page.getByLabel("Assignee", { exact: true }).fill("Kim");
  await page.getByLabel("Tags", { exact: true }).fill("beta, launch");
  await page.getByRole("button", { name: "Save" }).click();
  await page.waitForURL(/\/entry\/todo(%3A|:)line-up-12-beta-testers$/); // a new name is a new id
  await page.getByRole("heading", { name: "Line up 12 beta testers", level: 2 }).waitFor();
  await page.getByText("Done · for Kim · due 2026-12-01").waitFor();
  assert.ok(await page.getByText("launch", { exact: true }).isVisible());
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("on a phone the to-do editor's fields are 16px or more (no iPhone zoom), and Due and Starts share a row", async () => {
  const page = await h.open("/entry/todo%3Apaint", { viewport: { width: 360, height: 800 } });
  await page.getByRole("button", { name: "Edit" }).click({ timeout: 15_000 });
  await page.getByRole("heading", { name: /Edit todo: Paint/ }).waitFor();
  const small = await page.evaluate(() => [...document.querySelectorAll("input, textarea, select")]
    .filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16).map((el) => el.getAttribute("aria-label") ?? el.outerHTML.slice(0, 60)));
  assert.deepEqual(small, []);
  const due = await page.getByLabel("Due", { exact: true }).boundingBox();
  const starts = await page.getByLabel("Starts", { exact: true }).boundingBox();
  assert.ok(Math.abs(due.y - starts.y) < 2 && starts.x > due.x, `Due ${JSON.stringify(due)}, Starts ${JSON.stringify(starts)}`);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "nothing wider than the screen");
  // Waiting on's matches are on top: what is under the middle of each is the match itself, not the Detail field below
  await page.getByLabel("Search Waiting on").fill("a");
  const options = page.getByRole("listbox", { name: "Matches for Waiting on" }).getByRole("option");
  assert.ok(await options.count() > 0);
  for (const o of await options.all()) {
    await o.scrollIntoViewIfNeeded();
    assert.ok(await o.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }),
      `covered: ${await o.textContent()}`);
  }
  assert.equal(await page.getByLabel("Search Waiting on").getAttribute("autocomplete"), "off");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a to-do marked done takes a done date, which backdates it; open again drops it", async () => {
  const page = await h.open("/entry/todo%3Abeta-list");
  await page.getByRole("button", { name: "Edit" }).click({ timeout: 15_000 });
  await page.getByRole("heading", { name: /Edit todo:/ }).waitFor();
  assert.equal(await page.getByLabel("Done on", { exact: true }).count(), 0, "only for a done to-do");
  await page.getByLabel("Status", { exact: true }).selectOption("done");
  await page.getByLabel("Done on", { exact: true }).fill("2026-11-20");
  await page.getByRole("button", { name: "Save" }).click();
  await page.waitForURL(/\/entry\/todo(%3A|:)beta-list$/);
  const meta = await page.evaluate(() => window.__mock.lastEdit.meta);
  assert.equal(meta.status, "done");
  assert.equal(meta.done_at, "2026-11-20");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("Waiting on is a search: nothing listed until typed, a match is picked by keyboard, a chip takes it out again", async () => {
  const page = await h.open("/entry/todo%3Apaint");
  await page.getByRole("button", { name: "Edit" }).click({ timeout: 15_000 });
  await page.getByRole("heading", { name: /Edit todo: Paint/ }).waitFor();
  // what it waits on shows as a chip; no other to-do is listed
  const group = page.getByRole("group", { name: "Waiting on" });
  await group.getByRole("button", { name: /Hang drywall/ }).waitFor();
  assert.equal(await page.getByRole("button", { name: /Line up 10 beta testers/ }).count(), 0);
  // typing offers matches; arrows and Enter pick one, which joins the chips and clears the box
  const box = page.getByRole("combobox", { name: "Search Waiting on" });
  await box.fill("beta");
  await page.getByRole("option", { name: "Line up 10 beta testers" }).waitFor();
  await box.press("ArrowDown");
  await box.press("Enter");
  await group.getByRole("button", { name: /Line up 10 beta testers/ }).waitFor();
  assert.equal(await box.inputValue(), "");
  // a chosen one is not offered again, nor the to-do itself
  await box.fill("beta");
  assert.equal(await page.getByRole("option", { name: "Line up 10 beta testers" }).count(), 0);
  await box.fill("paint");
  assert.equal(await page.getByRole("option", { name: "Paint" }).count(), 0);
  await box.fill("");
  // pressing a chip takes it out
  await group.getByRole("button", { name: /Hang drywall/ }).click();
  await page.getByRole("button", { name: "Save" }).click();
  await page.waitForURL(/\/entry\/todo(%3A|:)paint$/);
  const sent = await page.evaluate(() => window.__mock.lastEdit.blocked_by);
  assert.deepEqual(sent, ["todo:beta-list"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a date field has a calendar button with an icon, and a day picked there fills the field", async () => {
  const page = await h.open("/entry/todo%3Apaint");
  await page.getByRole("button", { name: "Edit" }).click({ timeout: 15_000 });
  await page.getByRole("heading", { name: /Edit todo: Paint/ }).waitFor();
  const button = page.getByRole("button", { name: "Pick a day for Due" });
  await button.waitFor();
  assert.equal(await button.locator("svg").count(), 1, "the button draws a calendar icon");
  await button.click(); // opens the browser's picker (nothing to see headless), without an error
  // what the picker sends back lands in the field
  await page.locator('input[type="date"]').first().evaluate((el) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    set.call(el, "2027-03-04");
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  assert.equal(await page.getByLabel("Due", { exact: true }).inputValue(), "2027-03-04");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a page opens its editor from Edit, and Cancel goes back untouched", async () => {
  const page = await h.open("/notes/project%3Alaunch");
  await page.getByRole("button", { name: "Edit" }).click({ timeout: 15_000 });
  await page.getByRole("heading", { name: "Edit project: Launch", level: 2 }).waitFor();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.waitForURL(/\/notes\/project(%3A|:)launch$/);
  const edits = await page.evaluate(() => window.__mock.calls.filter(([n]) => n === "editEntity").length);
  assert.equal(edits, 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a renamed page has a new address, and the old one still opens it", async () => {
  const page = await h.open("/notes/project%3Aacme");
  await page.getByRole("button", { name: "Edit" }).first().click({ timeout: 15_000 });
  const name = page.getByLabel("Name", { exact: true }).filter({ visible: true });
  // any of them: the page's own add box (also "Name") stays mounted, hidden, under the editor
  await page.waitForFunction(() => [...document.querySelectorAll('input[aria-label="Name"]')].some((i) => i.value === "Acme Notes"), null, { timeout: 8_000 });
  await name.fill("Acme Docs");
  assert.equal(await name.inputValue(), "Acme Docs");
  await page.getByRole("button", { name: "Save" }).click();
  await page.waitForFunction(() => decodeURIComponent(location.pathname).endsWith("/notes/project:acme-docs"), null, { timeout: 8_000 }).catch(async () => { throw new Error(`after Save, at ${page.url()}: ${(await page.innerText("body")).slice(0, 600)}`); });
  await page.getByRole("heading", { name: "Acme Docs" }).waitFor();
  // Back is the old address (an in-app navigation, so the mock keeps the rename): it shows the page and the new address.
  await page.goBack();
  await page.waitForFunction(() => decodeURIComponent(location.pathname).endsWith("/notes/project:acme-docs"), null, { timeout: 8_000 }).catch(async (e) => { throw new Error(`after Back, at ${page.url()}: ${(await page.innerText("body")).slice(0, 400)}`); });
  await page.getByRole("heading", { name: "Acme Docs" }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});
