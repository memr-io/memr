// The to-do and page lists against ui/'s fixture-backed mock client (dist-mock/, from `npm run build:mock`): the same sample data
// the old app's browser tests use, so both apps can be held to the same behaviour.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { start } from "./helpers.mjs";

let h;
before(async () => { h = await start("dist-mock"); });
after(async () => { await h?.close(); });

test("My to-dos groups open work: ready first, then what waits on others", async () => {
  const page = await h.open("/next/todos");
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
  const page = await h.open("/next/todos");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.waitForURL(/view=done/);
  await page.getByText("Talk to 5-10 customers").waitFor();
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  await page.getByRole("heading", { name: /Step 1/ }).waitFor();
  await page.getByRole("button", { name: /^Sam \d+$/ }).click();
  await page.waitForURL(/who=sam/);
  // claude's to-do is filtered out (the previous list stays up until the new one is in)
  await page.getByText("Switch on the 90-day clean-up").waitFor({ state: "detached" });
  await page.reload();
  await page.getByRole("heading", { name: /Step 1/ }).waitFor();
  assert.equal(await page.getByRole("button", { name: /^Sam \d+$/ }).getAttribute("aria-pressed"), "true");
  await page.close();
});

test("ticking a to-do marks it done and it leaves the open list", async () => {
  const page = await h.open("/next/todos");
  const box = page.getByRole("checkbox", { name: "Done: Security summary page" });
  await box.waitFor({ timeout: 15_000 });
  await box.click();
  await page.getByRole("status").filter({ hasText: "Done" }).waitFor();
  await page.getByText("Security summary page").waitFor({ state: "detached" });
  await page.close();
});

test("adding a to-do puts it in the list", async () => {
  const page = await h.open("/next/todos");
  await page.getByRole("heading", { name: /Ready to start/ }).waitFor({ timeout: 15_000 });
  await page.getByLabel("Name", { exact: true }).fill("Buy more coffee");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByText("Buy more coffee").waitFor();
  await page.close();
});

test("the pages outline nests and folds, with open counts", async () => {
  const page = await h.open("/next/pages");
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
  const page = await h.open("/next/pages");
  await page.getByRole("link", { name: "Launch" }).click();
  await page.waitForURL(/\/next\/pages\/project(%3A|:)launch$/);
  await page.getByRole("heading", { name: "Launch", level: 2 }).waitFor();
  const trail = page.getByRole("navigation", { name: "Where this page is" });
  assert.ok(await trail.getByRole("link", { name: "Acme Notes" }).isVisible());
  // Inside: pages and to-dos nested at any depth.
  await page.getByRole("link", { name: "Beta program" }).waitFor();
  assert.ok(await page.getByRole("link", { name: "Write the exit survey" }).isVisible());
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

test("a page that no longer exists says so", async () => {
  const page = await h.open("/next/pages/project%3Agone");
  await page.getByText("This page no longer exists.").waitFor({ timeout: 15_000 });
  await page.close();
});
