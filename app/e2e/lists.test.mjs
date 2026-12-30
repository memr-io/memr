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

test("the notes explorer nests and folds, with open counts, and other types in folders", async () => {
  const page = await h.open("/notes");
  await page.getByRole("link", { name: "Acme Notes" }).waitFor({ timeout: 15_000 });
  assert.equal(await page.getByRole("link", { name: "Beta program" }).count(), 0, "nested pages start folded");
  await page.getByRole("button", { name: "Expand Acme Notes" }).click();
  await page.getByRole("button", { name: "Expand Launch" }).click();
  await page.getByRole("link", { name: "Beta program" }).waitFor();
  await page.getByRole("button", { name: "Collapse Acme Notes" }).click();
  await page.getByRole("link", { name: "Beta program" }).waitFor({ state: "detached" });
  const row = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: "House: finish basement" }) }).first();
  assert.match(await row.innerText(), /\d/, "a page with open to-dos shows how many");
  assert.ok(await page.getByRole("button", { name: /^Memories, \d+$/ }).isVisible(), "a memory note is in its folder");
  await page.close();
});

test("a page shows where it sits, its working notes and what is inside", async () => {
  const page = await h.open("/notes");
  await page.getByRole("button", { name: "Expand Acme Notes" }).click();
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

test("on a phone a page has a bar with Back and no tabs under it, and opened from outside Back is the to-dos", async () => {
  const page = await h.open("/notes/project%3Abeta", { viewport: PHONE });
  await page.getByRole("heading", { name: "Beta program", level: 2 }).waitFor({ timeout: 15_000 });
  assert.equal(await page.getByRole("navigation", { name: "Note tree" }).count(), 0);
  assert.equal(await page.getByTestId("tabbar").count(), 0);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.waitForURL(/\/todos$/);
  await page.getByTestId("tabbar").waitFor();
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

test("/people opens Notes' People folder; added people are listed in it by name, and a person's page has the explorer", async () => {
  const page = await h.open("/people");
  await page.waitForURL(/\/notes\?type=person$/, { timeout: 15_000 });
  const side = page.getByTestId("sidebar");
  assert.equal(await side.getByRole("tab", { name: /Notes/ }).getAttribute("aria-selected"), "true");
  const tree = page.getByRole("navigation", { name: "Note tree" });
  await tree.getByRole("link", { name: "Acme Notes" }).waitFor();
  assert.equal(await page.getByRole("group", { name: "Type" }).count(), 0, "no type chips");
  // No people yet, so no People folder; adding one (the folder the address asked for is the first kind) makes it.
  assert.equal(await tree.getByRole("button", { name: /^People/ }).count(), 0);
  // New note pops a form; the folder the address asked for is the kind picked at first, and the new entry opens.
  for (const name of ["Zoe Park", "Ana Lima"]) {
    await page.getByRole("button", { name: "New note" }).click();
    const form = page.getByRole("dialog", { name: "New note" });
    await form.getByRole("textbox", { name: "Name" }).fill(name);
    await form.getByRole("button", { name: "Create" }).click();
    await form.waitFor({ state: "detached" });
    await page.getByRole("heading", { name, level: 2 }).waitFor();
    await tree.getByRole("link", { name }).waitFor();
  }
  assert.equal(await tree.getByRole("button", { name: "People, 2" }).getAttribute("aria-expanded"), "true");
  assert.deepEqual(await tree.getByRole("list", { name: "People" }).getByRole("link").allInnerTexts(), ["Ana Lima", "Zoe Park"]);
  // A person's page: the same explorer beside it, People open and them marked.
  await tree.getByRole("link", { name: "Zoe Park" }).click();
  await page.getByRole("heading", { name: "Zoe Park", level: 2 }).waitFor();
  await tree.getByRole("link", { name: "Ana Lima" }).click();
  await page.waitForURL(/\/notes\/entry\/person%3Aana-lima$/);
  await page.getByRole("heading", { name: "Ana Lima", level: 2 }).waitFor();
  const beside = page.getByRole("navigation", { name: "Note tree" });
  assert.equal(await beside.getByRole("link", { name: "Ana Lima" }).getAttribute("aria-current"), "page");
  assert.equal(await beside.getByRole("button", { name: "People, 2" }).getAttribute("aria-expanded"), "true");
  assert.equal(await beside.getByRole("button", { name: "Topics, 1" }).getAttribute("aria-expanded"), "false");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("New note asks for what its type needs, and saves only that", async () => {
  const page = await h.open("/notes");
  const tree = page.getByRole("navigation", { name: "Note tree" });
  await tree.getByRole("link", { name: "Acme Notes" }).waitFor({ timeout: 15_000 });
  await page.getByRole("button", { name: "New note" }).click();
  const form = page.getByRole("dialog", { name: "New note" });
  const field = (name) => form.getByRole("combobox", { name, exact: true });
  const offers = (name) => form.getByRole("listbox", { name: `Suggestions for ${name}` });
  const type = field("Type");
  assert.deepEqual(await type.locator("option").allInnerTexts(), ["Project", "Note", "Topic", "Goal", "Person", "Place", "Organization", "Journal entry"]);
  // a project: where it goes (found by part of its name) and what it is for
  await form.getByRole("textbox", { name: "Name" }).fill("Sam Reed");
  await field("Inside").fill("acme");
  await offers("Inside").getByRole("option", { name: "Acme Notes" }).click();
  assert.equal(await field("Inside").inputValue(), "Acme Notes");
  assert.equal(await field("Relationship").count(), 0);
  // a person: who they are to you; what was typed stays, and Inside is gone
  await type.selectOption("person");
  assert.equal(await form.getByRole("textbox", { name: "Name" }).inputValue(), "Sam Reed");
  assert.equal(await field("Inside").count(), 0);
  // a relationship is finished from the keyboard, and Enter on a suggestion does not send the form
  await field("Relationship").fill("frie");
  await field("Relationship").press("ArrowDown");
  await field("Relationship").press("Enter");
  assert.equal(await field("Relationship").inputValue(), "friend");
  // Notes is the markdown editor, and [[ finds what to link to
  const notes = form.getByRole("textbox", { name: "Notes" });
  await notes.pressSequentially("Plays bass.");
  await notes.press("Control+a");
  await form.getByRole("button", { name: "Bold" }).click();
  await notes.press("End");
  await notes.pressSequentially(" On [[Acme No");
  await offers("links").getByRole("option", { name: /^Acme Notes/ }).first().waitFor();
  await notes.press("Enter");
  assert.equal(await notes.inputValue(), "**Plays bass.** On [[Acme Notes]]");
  await form.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/\/notes\/entry\/person(%3A|:)sam-reed$/);
  await page.getByText("Plays bass.").waitFor();
  await page.getByText("person · friend").waitFor();
  // a note inside a project, on a short window: the form scrolls and Create stays in reach
  await page.setViewportSize({ width: 1280, height: 360 });
  await page.getByRole("button", { name: "New note" }).click();
  await type.selectOption("note");
  await form.getByRole("textbox", { name: "Name" }).fill("Pricing");
  assert.equal(await form.getByRole("textbox", { name: "Detail" }).inputValue(), "", "the form starts empty again");
  await field("Inside").fill("acme");
  await field("Inside").press("Enter"); // the best match
  assert.equal(await field("Inside").inputValue(), "Acme Notes");
  const box = await form.getByRole("button", { name: "Create" }).boundingBox();
  assert.ok(box.y >= 0 && box.y + box.height <= 360, `Create is on screen: ${JSON.stringify(box)}`);
  await form.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/\/notes\/note(%3A|:)pricing$/);
  await tree.getByRole("link", { name: "Pricing" }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the edit page finishes tags, types and who does it with what is already used", async () => {
  const page = await h.open("/notes?type=person");
  const offers = (name) => page.getByRole("listbox", { name: `Suggestions for ${name}` });
  const add = async (name, rel, tags) => {
    await page.getByRole("button", { name: "New note" }).click({ timeout: 15_000 });
    const form = page.getByRole("dialog", { name: "New note" });
    await form.getByRole("textbox", { name: "Name" }).fill(name);
    await form.getByRole("combobox", { name: "Relationship" }).fill(rel);
    await form.getByRole("combobox", { name: "Tags" }).fill(tags);
    await form.getByRole("button", { name: "Create" }).click();
    await page.getByRole("heading", { name, level: 2 }).waitFor();
  };
  await add("Kim Lee", "drum tech", "crew, touring");
  await add("Jo Park", "", "");
  await page.getByRole("link", { name: "Edit" }).or(page.getByRole("button", { name: "Edit" })).first().click();
  // a type somebody already has comes before the common ones
  const type = page.getByRole("combobox", { name: "Type", exact: true });
  await type.click();
  assert.equal(await offers("Type").getByRole("option").first().innerText(), "drum tech");
  await offers("Type").getByRole("option", { name: "drum tech" }).click();
  assert.equal(await type.inputValue(), "drum tech");
  // tags, one at a time; one that is there is not offered again
  const tags = page.getByRole("combobox", { name: "Tags", exact: true });
  await tags.fill("cr");
  await offers("Tags").getByRole("option", { name: "crew" }).click();
  assert.equal(await tags.inputValue(), "crew, ");
  await tags.press("End");
  await tags.pressSequentially("t");
  await offers("Tags").getByRole("option", { name: "touring" }).waitFor();
  assert.equal(await offers("Tags").getByRole("option", { name: "crew" }).count(), 0);
  await tags.press("Escape");
  assert.equal(await offers("Tags").count(), 0);
  // who does a new to-do
  await page.goto(new URL("/todos", page.url()).href);
  const who = page.getByRole("combobox", { name: "Who does it" });
  await who.fill("cla", { timeout: 15_000 });
  await offers("Who does it").getByRole("option", { name: "claude" }).click();
  assert.equal(await who.inputValue(), "claude");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the Notes tab is an explorer: top-level projects and notes, then type folders with counts, and it works from the keyboard", async () => {
  const old = await h.open("/pages/project%3Alaunch");
  await old.waitForURL(/\/notes\/project(%3A|:)launch$/, { timeout: 15_000 });
  const page = await h.open("/pages");
  await page.waitForURL(/\/notes$/, { timeout: 15_000 });
  const tree = page.getByRole("navigation", { name: "Note tree" });
  await tree.getByRole("link", { name: "Acme Notes" }).waitFor({ timeout: 15_000 });
  assert.ok(await tree.getByRole("link", { name: "House: finish basement" }).isVisible());
  // A topic at the top lives in its folder, which is closed until opened, and lists nothing until then.
  const topics = tree.getByRole("button", { name: "Topics, 1" });
  assert.equal(await topics.getAttribute("aria-expanded"), "false");
  assert.equal(await tree.getByRole("link", { name: "MCP connectors" }).count(), 0);
  await topics.click();
  await tree.getByRole("link", { name: "MCP connectors" }).waitFor();
  // Keyboard: arrows move between entries, right opens a branch, left closes it.
  const acme = tree.getByRole("link", { name: "Acme Notes" });
  await acme.focus();
  await page.keyboard.press("ArrowRight");
  await tree.getByRole("link", { name: "Launch", exact: true }).waitFor();
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Backlog");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowLeft");
  await tree.getByRole("link", { name: "Launch", exact: true }).waitFor({ state: "detached" });
  await page.keyboard.press("End");
  assert.match(await page.evaluate(() => document.activeElement?.textContent), /^›Memories1$/, "folders come last");
  await page.keyboard.press("ArrowUp");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "MCP connectors");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowLeft");
  await tree.getByRole("link", { name: "MCP connectors" }).waitFor({ state: "detached" });
  // /notes?type=topic opens that folder; a topic's page marks it there.
  await page.goto(page.url() + "?type=topic");
  await tree.getByRole("link", { name: "MCP connectors" }).click();
  await page.waitForURL(/\/notes\/topic(%3A|:)mcp$/);
  await page.waitForFunction(() => document.querySelector('[aria-label="Note tree"] [aria-current="page"]')?.textContent === "MCP connectors");
  assert.deepEqual([...old.errors, ...page.errors], []);
  await old.close(); await page.close();
});

test("the Notes tab opens beside its explorer, and opening an entry from it changes only the page", async () => {
  const page = await h.open("/notes");
  const tree = page.getByRole("navigation", { name: "Note tree" });
  await tree.getByRole("link", { name: "Acme Notes" }).waitFor({ timeout: 15_000 });
  assert.ok(await page.getByRole("separator", { name: "Note tree width" }).isVisible(), "the tree is the resizable column");
  // mark the explorer's element: if opening a note made a new explorer, the mark is gone
  await page.evaluate(() => document.querySelector('[aria-label="Note tree"]').setAttribute("data-kept", "1"));
  await tree.getByRole("button", { name: "Topics, 1" }).click();
  await tree.getByRole("link", { name: "MCP connectors" }).click();
  await page.getByRole("heading", { name: "MCP connectors", level: 2 }).waitFor();
  await tree.getByRole("link", { name: "Acme Notes" }).click();
  await page.getByRole("heading", { name: "Acme Notes", level: 2 }).waitFor();
  assert.equal(await page.locator('[aria-label="Note tree"]').count(), 1, "one explorer");
  assert.equal(await page.locator('[aria-label="Note tree"][data-kept="1"]').count(), 1, "the same explorer");
  assert.equal(await tree.getByRole("button", { name: "Topics, 1" }).getAttribute("aria-expanded"), "true", "what was opened stays open");
  // New note: a form pops up, and Cancel puts it away without adding anything
  await page.getByRole("button", { name: "New note" }).click();
  const form = page.getByRole("dialog", { name: "New note" });
  await form.getByRole("textbox", { name: "Name" }).fill("Never mind");
  await form.getByRole("button", { name: "Cancel" }).click();
  await form.waitFor({ state: "detached" });
  assert.equal(await tree.getByRole("link", { name: "Never mind" }).count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("on a phone the Notes tab's explorer fills the screen, and its tab goes back to it from a note left open", async () => {
  const page = await h.open("/notes", { viewport: PHONE });
  const tree = page.getByRole("navigation", { name: "Note tree" });
  await tree.getByRole("link", { name: /^Acme Notes/ }).waitFor({ timeout: 15_000 });
  await tree.getByRole("button", { name: "Topics, 1" }).click();
  await tree.getByRole("link", { name: "MCP connectors" }).click();
  await page.getByRole("heading", { name: "MCP connectors", level: 2 }).waitFor();
  await page.goto(new URL("/notes/project%3Abeta", page.url()).href);
  await page.getByRole("button", { name: "Back", exact: true }).click({ timeout: 15_000 });
  await page.getByTestId("tabbar").getByRole("tab", { name: "Notes" }).click();
  await tree.getByRole("link", { name: /^Acme Notes/ }).waitFor();
  assert.match(page.url(), /\/notes$/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("on a phone a to-do is added from the bar's plus, whose form is empty the next time", async () => {
  const page = await h.open("/todos", { viewport: PHONE });
  const name = page.getByRole("textbox", { name: "Name" });
  await page.getByRole("button", { name: "Add a to-do" }).click({ timeout: 15_000 });
  await name.fill("Buy screws");
  await name.press("Enter");
  await page.getByRole("link", { name: /^Buy screws/ }).waitFor();
  await page.getByRole("button", { name: "Add a to-do" }).click();
  assert.equal(await name.inputValue(), "");
  await page.getByRole("button", { name: "Close" }).click();
  await page.waitForURL(/\/todos$/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("on a phone Settings is a list of pages, and an address that names a section opens it", async () => {
  const page = await h.open("/settings", { viewport: PHONE });
  await page.getByRole("link", { name: "Lanes" }).click({ timeout: 15_000 });
  await page.waitForURL(/\/section\/lanes$/);
  await page.getByRole("heading", { name: "Lanes", level: 2 }).waitFor();
  await page.goto(new URL("/settings?tab=about", page.url()).href);
  await page.waitForURL(/\/section\/about$/);
  // and a window made wide has it as one page again
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.waitForURL(/\/settings\?tab=about$/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("in a narrow window adding comes up over the page, which stays in sight but out of reach; Escape, a press beside, a drag down and Back close it", async () => {
  const page = await h.open("/todos", { viewport: PHONE });
  const sheet = page.getByTestId("sheet");
  const list = page.getByText("Hang drywall", { exact: true }).first();
  const open = async () => { await page.getByRole("button", { name: "Add a to-do" }).click(); await sheet.waitFor(); };
  await list.waitFor();
  await open();
  assert.ok(await list.isVisible(), "the list shows behind the sheet");
  assert.equal(await list.evaluate((e) => !!e.closest("[inert]")), true, "and cannot be reached");
  assert.match(page.url(), /\/add\?/);
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "detached" });
  await page.waitForURL(/\/todos$/);
  assert.equal(await list.evaluate((e) => !!e.closest("[inert]")), false);
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Add a to-do"); // the keyboard is where it was
  await open();
  await page.mouse.click(195, 60);
  await sheet.waitFor({ state: "detached" });
  await open();
  await page.waitForTimeout(400); // risen
  const at = await sheet.boundingBox();
  await page.mouse.move(195, at.y + 10); await page.mouse.down(); await page.mouse.move(195, at.y + 90, { steps: 4 }); await page.mouse.move(195, at.y + 200, { steps: 4 }); await page.mouse.up();
  await sheet.waitFor({ state: "detached" });
  await page.waitForURL(/\/todos$/);
  await open();
  await page.goBack();
  await sheet.waitFor({ state: "detached" });
  assert.ok(await list.isVisible());
  await page.close();
});

test("in a narrow window the page makes room for the on-screen keyboard: the tab bar goes, and a sheet stands on it", async () => {
  const page = await h.open("/timeline/journal", { viewport: PHONE });
  const bar = page.getByTestId("tabbar");
  await bar.waitFor({ timeout: 15_000 });
  // a desktop browser has no such keyboard: its report of one is made here
  const keyboard = (px) => page.evaluate((px) => {
    Object.defineProperty(window.visualViewport, "height", { configurable: true, value: window.innerHeight - px });
    window.visualViewport.dispatchEvent(new Event("resize"));
  }, px);
  await keyboard(300);
  await bar.waitFor({ state: "detached" });
  await keyboard(60); // the browser's own bar, not a keyboard
  await bar.waitFor();
  await bar.getByRole("tab", { name: "To-dos" }).click();
  await page.getByRole("button", { name: "Add a to-do" }).click();
  const sheet = page.getByTestId("sheet");
  await sheet.waitFor();
  await keyboard(300);
  await page.waitForFunction(() => { const r = document.querySelector("[data-testid=sheet]").getBoundingClientRect(); return Math.abs(r.bottom - (window.innerHeight - 300)) < 2 && r.top >= 0; });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the browser's bar and what shows past the page's ends have the page's color, light and dark", async () => {
  const page = await h.open("/todos", { viewport: PHONE });
  await page.getByTestId("tabbar").waitFor({ timeout: 15_000 });
  const colors = () => page.evaluate(() => ({
    bar: [...document.querySelectorAll("meta[name=theme-color]")].find((m) => matchMedia(m.media).matches).content,
    past: getComputedStyle(document.documentElement).backgroundColor,
  }));
  await page.emulateMedia({ colorScheme: "light" });
  assert.deepEqual(await colors(), { bar: "#f6f1e7", past: "rgb(246, 241, 231)" });
  await page.emulateMedia({ colorScheme: "dark" });
  assert.deepEqual(await colors(), { bar: "#16140f", past: "rgb(22, 20, 15)" });
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.waitForFunction(() => [...document.querySelectorAll("meta[name=theme-color]")].some((m) => m.content === "#1d1a13")); // a wide window's header
  await page.close();
});
