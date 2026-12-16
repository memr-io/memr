// The to-do and page lists against the fixture-backed mock client (e2e/mock; dist-mock/, from `npm run build:mock`).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { PHONE, start } from "./helpers.mjs";

let h;
before(async () => { h = await start("dist-mock"); });
after(async () => { await h?.close(); });

test("My to-dos groups open work: ready first, then what waits on others", async () => {
  const page = await h.open("/todos");
  await page.getByRole("heading", { name: /Ready to start/ }).waitFor({ timeout: 15_000 });
  await page.getByRole("heading", { name: /Waiting on others/ }).waitFor();
  assert.ok(await page.getByRole("checkbox", { name: "Done: Line up 10 beta testers" }).isVisible());
  // Paint waits on Hang drywall: it says so, and links to it.
  const paint = page.getByRole("listitem").filter({ hasText: /^Paint/ });
  assert.ok(await paint.getByText("Waiting on").isVisible());
  assert.ok(await paint.getByRole("link", { name: "Hang drywall" }).isVisible());
  // Finished to-dos are not in the open view.
  assert.equal(await page.getByText("Talk to 5-10 customers").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("views and the who filter live in the address", async () => {
  const page = await h.open("/todos");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.waitForURL(/view=done/);
  await page.getByText("Talk to 5-10 customers").waitFor();
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  await page.getByRole("heading", { name: /Step 1/ }).waitFor();
  await page.getByRole("combobox", { name: "Assignee" }).selectOption("sam");
  await page.waitForURL(/who=sam/);
  // claude's to-do is filtered out (the previous list stays up until the new one is in)
  await page.getByText("Switch on the 90-day clean-up").waitFor({ state: "detached" });
  await page.reload();
  await page.getByRole("heading", { name: /Step 1/ }).waitFor();
  assert.equal(await page.getByRole("combobox", { name: "Assignee" }).inputValue(), "sam");
  await page.close();
});

test("ticking a to-do marks it done and it leaves the open list", async () => {
  const page = await h.open("/todos");
  const box = page.getByRole("checkbox", { name: "Done: Security summary page" });
  await box.waitFor({ timeout: 15_000 });
  await box.click();
  await page.getByRole("status").filter({ hasText: "Done" }).waitFor();
  await page.getByText("Security summary page").waitFor({ state: "detached" });
  await page.close();
});

test("adding a to-do puts it in the list", async () => {
  const page = await h.open("/todos");
  await page.getByRole("heading", { name: /Ready to start/ }).waitFor({ timeout: 15_000 });
  await page.getByLabel("Name", { exact: true }).fill("Buy more coffee");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByText("Buy more coffee").waitFor();
  await page.close();
});

test("the pages outline nests and folds, with open counts", async () => {
  const page = await h.open("/notes");
  await page.getByRole("link", { name: "Acme Notes" }).waitFor({ timeout: 15_000 });
  assert.ok(await page.getByRole("link", { name: "Beta program" }).isVisible(), "nested pages show unfolded");
  await page.getByRole("button", { name: "Collapse Acme Notes" }).click();
  await page.getByRole("link", { name: "Beta program" }).waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Expand Acme Notes" }).click();
  await page.getByRole("link", { name: "Beta program" }).waitFor();
  assert.ok(await page.getByText("memory", { exact: true }).isVisible(), "a page that is not a project shows its kind");
  await page.close();
});

test("a page shows where it sits, its working notes and what is inside", async () => {
  const page = await h.open("/notes");
  await page.getByRole("link", { name: "Launch" }).click();
  await page.waitForURL(/\/notes\/project(%3A|:)launch$/);
  await page.getByRole("heading", { name: "Launch", level: 2 }).waitFor();
  const trail = page.getByRole("navigation", { name: "Where this note is" });
  assert.ok(await trail.getByRole("link", { name: "Acme Notes" }).isVisible());
  // Inside: pages and to-dos nested at any depth (its rows, not the page tree beside them).
  const inside = (name) => page.getByRole("link", { name }).and(page.locator("[data-row]"));
  await inside("Beta program").waitFor();
  assert.ok(await inside("Write the exit survey").isVisible());
  // Its to-dos as Open.
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await page.getByRole("heading", { name: /Ready to start/ }).waitFor();
  assert.equal(await page.getByText("Hang drywall").count(), 0, "to-dos of other pages are not here");

  await trail.getByRole("link", { name: "Acme Notes" }).click();
  await page.getByRole("heading", { name: "Acme Notes", level: 2 }).waitFor();
  await page.getByRole("heading", { name: /Rules/ }).waitFor();
  assert.ok(await page.getByText("Export added to Settings", { exact: false }).isVisible(), "the log's last lines");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a page shows the page tree beside it on wide screens, its branch open and itself marked", async () => {
  const page = await h.open("/notes/project%3Abeta");
  const tree = page.getByRole("navigation", { name: "Note tree" });
  await tree.getByRole("link", { name: "Beta program" }).waitFor({ timeout: 15_000 });
  assert.equal(await tree.getByRole("link", { name: "Beta program" }).getAttribute("aria-current"), "page");
  // Its parents and their other pages are open; nothing in the tree is a to-do.
  for (const name of ["Acme Notes", "Launch", "Backlog", "Decisions"]) assert.ok(await tree.getByRole("link", { name, exact: true }).isVisible(), name);
  assert.equal(await tree.getByText("Write the exit survey").count(), 0);
  // A folded branch opens, and a page opened from the tree becomes the marked one.
  await tree.getByRole("button", { name: "Collapse Launch" }).click();
  await tree.getByRole("link", { name: "Beta program" }).waitFor({ state: "detached" });
  await tree.getByRole("link", { name: "Backlog" }).click();
  await page.getByRole("heading", { name: "Backlog", level: 2 }).waitFor();
  await page.waitForFunction(() => document.querySelector('[aria-label="Note tree"] [aria-current="page"]')?.textContent === "Backlog");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("on a phone the page tree is behind a button", async () => {
  const page = await h.open("/notes/project%3Abeta", { viewport: PHONE });
  await page.getByRole("heading", { name: "Beta program", level: 2 }).waitFor({ timeout: 15_000 });
  assert.equal(await page.getByRole("navigation", { name: "Note tree" }).count(), 0);
  await page.getByRole("button", { name: "Note tree" }).click();
  const tree = page.getByRole("navigation", { name: "Note tree" });
  await tree.getByRole("link", { name: "Acme Notes" }).waitFor();
  assert.equal(await tree.getByRole("link", { name: "Beta program" }).getAttribute("aria-current"), "page");
  await page.getByRole("button", { name: "Hide note tree" }).click();
  await tree.waitFor({ state: "detached" });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a page's [[links]] open the pages they name", async () => {
  const page = await h.open("/notes/project%3Aacme");
  const pages = page.locator("[dir=auto]", { hasText: /^Pages: / });
  await pages.getByRole("link", { name: "Backlog" }).waitFor({ timeout: 15_000 });
  assert.equal(await pages.getByText("no entry with this name yet").count(), 0);
  assert.equal(await page.getByLabel(/no entry with this name yet/).count(), 0, "every name is a page here");
  await pages.getByRole("link", { name: "Backlog" }).click();
  await page.getByRole("heading", { name: "Backlog", level: 2 }).waitFor();
  assert.match(decodeURIComponent(page.url()), /\/notes\/project:backlog$/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the page tree's width changes with the keyboard or a drag, and is remembered", async () => {
  const page = await h.open("/notes/project%3Abeta");
  const edge = page.getByRole("separator", { name: "Note tree width" });
  await edge.waitFor({ timeout: 15_000 });
  const tree = page.getByRole("navigation", { name: "Note tree" });
  const width = async () => Math.round((await tree.boundingBox()).width);
  assert.equal(await edge.getAttribute("aria-valuenow"), "240");
  const before = await width();
  await edge.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  assert.equal(await edge.getAttribute("aria-valuenow"), "272");
  assert.equal(await width(), before + 32, "the tree grows with it");
  // a drag moves the edge with the pointer
  const box = await edge.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + 200, { steps: 5 });
  await page.mouse.up();
  assert.equal(await edge.getAttribute("aria-valuenow"), "332");
  // too far is held at the limit: half the window here
  await edge.focus();
  for (let i = 0; i < 40; i++) await page.keyboard.press("ArrowRight");
  assert.equal(await edge.getAttribute("aria-valuenow"), "560");
  await page.keyboard.press("Home");
  assert.equal(await edge.getAttribute("aria-valuenow"), "240");
  await page.keyboard.press("ArrowLeft");
  await page.reload();
  await page.getByRole("separator", { name: "Note tree width" }).waitFor({ timeout: 15_000 });
  assert.equal(await page.getByRole("separator", { name: "Note tree width" }).getAttribute("aria-valuenow"), "224", "remembered");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a page that no longer exists says so", async () => {
  const page = await h.open("/notes/project%3Agone");
  await page.getByText("This note no longer exists.").waitFor({ timeout: 15_000 });
  await page.close();
});

test("Notes' People chip lists people, places and orgs by name, adds one, and opens it; /people still goes there", async () => {
  const page = await h.open("/people");
  await page.waitForURL(/\/notes\?type=person$/, { timeout: 15_000 });
  const side = page.getByTestId("sidebar");
  assert.equal(await side.getByRole("tab", { name: /Notes/ }).getAttribute("aria-selected"), "true");
  await page.getByText("No people yet.").waitFor();
  const add = page.getByRole("form", { name: "Add" });
  for (const name of ["Zoe Park", "Ana Lima"]) {
    await add.getByRole("textbox", { name: "Name" }).fill(name);
    await add.getByRole("button", { name: "Add" }).click();
    await page.getByRole("link", { name }).waitFor();
  }
  const names = await page.getByRole("list", { name: "People" }).getByRole("link").allInnerTexts();
  assert.deepEqual(names, ["Ana Lima", "Zoe Park"]);
  // Places is the next type: its own list, its own add form, and its place in the address.
  await page.getByRole("group", { name: "Type" }).getByRole("button", { name: "Places" }).click();
  await page.waitForURL(/\/notes\?type=place$/);
  await page.getByText("No places yet.").waitFor();
  assert.ok(await page.getByPlaceholder("Add a place…").isVisible());
  await page.getByRole("group", { name: "Type" }).getByRole("button", { name: "People" }).click();
  await page.waitForURL(/\/notes\?type=person$/);
  await page.getByRole("link", { name: "Ana Lima" }).click();
  await page.waitForURL(/\/entry\/person%3Aana-lima$/);
  await page.getByRole("heading", { name: "Ana Lima", level: 2 }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an old /pages address opens the note at /notes, and a type chip lists one type", async () => {
  const page = await h.open("/pages/project%3Alaunch");
  await page.waitForURL(/\/notes\/project(%3A|:)launch$/, { timeout: 15_000 });
  const all = await h.open("/pages");
  await all.waitForURL(/\/notes$/, { timeout: 15_000 });
  await all.getByRole("group", { name: "Type" }).getByRole("button", { name: "Projects" }).click();
  await all.waitForURL(/\/notes\?type=project$/);
  await all.getByRole("link", { name: "Launch" }).first().waitFor();
  assert.deepEqual([...page.errors, ...all.errors], []);
  await page.close(); await all.close();
});
