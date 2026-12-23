// Step 9: live updates, keyboard, pictures and the graph's tooltips, against the mock client (e2e/mock; dist-mock/).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { start } from "./helpers.mjs";

let h;
before(async () => { h = await start("dist-mock"); });
after(async () => { await h?.close(); });

/** A small real PNG, drawn by the page's own canvas. */
const png = async (page) => Buffer.from(await page.evaluate(() => {
  const c = document.createElement("canvas"); c.width = 8; c.height = 6;
  const g = c.getContext("2d"); g.fillStyle = "#c63"; g.fillRect(0, 0, 8, 6);
  return c.toDataURL("image/png").split(",")[1];
}), "base64");

test("a change announced by the service shows without a reload", async () => {
  const page = await h.open("/todos");
  await page.getByRole("link", { name: "Line up 10 beta testers" }).first().waitFor({ timeout: 15_000 });
  await page.evaluate(() => {
    window.__mock.mutate((notes) => notes.push({ id: "todo:from-elsewhere", kind: "todo", name: "Added somewhere else", status: "open" }));
    window.__mock.emit();
  });
  await page.getByRole("link", { name: "Added somewhere else" }).first().waitFor({ timeout: 5_000 });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a slow refresh shows Updating… with a spinner in the header, and a first load shows Loading…", async () => {
  const page = await h.open("/todos", { mock: { faults: { "notes:todo": { ms: [1500] } } } });
  const loading = page.getByTestId("busy");
  await loading.getByText("Loading…").waitFor({ timeout: 15_000 });
  assert.equal(await loading.getAttribute("role"), "status");
  assert.equal(await loading.locator("[role=progressbar]").count(), 1, "a spinner while the list loads");
  await page.getByRole("link", { name: "Line up 10 beta testers" }).first().waitFor({ timeout: 15_000 });
  const updating = page.getByTestId("updating");
  assert.equal(await updating.textContent(), "", "nothing while idle");
  await page.evaluate(() => { window.__mock.faults["*"] = { ms: [1500, 1500, 1500, 1500, 1500, 1500] }; window.__mock.emit(); });
  await updating.getByText("Updating…").waitFor({ timeout: 5_000 });
  assert.equal(await updating.getAttribute("aria-live"), "polite");
  assert.equal(await updating.locator("[role=progressbar]").count(), 1);
  await page.waitForFunction(() => document.querySelector("[data-testid=updating]")?.textContent === "", null, { timeout: 10_000 });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("with reduced motion the updating and loading labels show without a spinner", async () => {
  const page = await h.open("/todos");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await page.getByRole("link", { name: "Line up 10 beta testers" }).first().waitFor({ timeout: 15_000 });
  await page.evaluate(() => { window.__mock.faults["*"] = { ms: [1500, 1500, 1500, 1500, 1500, 1500] }; window.__mock.emit(); });
  const updating = page.getByTestId("updating");
  await updating.getByText("Updating…").waitFor({ timeout: 5_000 });
  assert.equal(await updating.locator("[role=progressbar]").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("on a phone a refresh shows its spinner alone, and the search box stays on the screen", async () => {
  const page = await h.open("/todos");
  await page.setViewportSize({ width: 360, height: 780 });
  await page.getByRole("link", { name: "Line up 10 beta testers" }).first().waitFor({ timeout: 15_000 });
  await page.evaluate(() => { window.__mock.faults["*"] = { ms: [1500, 1500, 1500, 1500, 1500, 1500] }; window.__mock.emit(); });
  const spinner = page.getByTestId("updating").locator("[role=progressbar]");
  await spinner.waitFor({ timeout: 5_000 });
  assert.equal(await spinner.getAttribute("aria-label"), "Updating…", "named for screen readers");
  assert.equal(await page.getByTestId("updating").textContent(), "");
  const box = await page.getByLabel("Search events, people and places").boundingBox();
  assert.ok(box.x + box.width <= 360, `the search box ends at ${box.x + box.width} of 360`);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a refresh waits while a form is open, and runs once it closes", async () => {
  const page = await h.open("/entry/todo%3Abeta-list/edit");
  await page.getByLabel("Name", { exact: true }).waitFor({ timeout: 15_000 });
  const count = () => page.evaluate(() => window.__mock.calls.filter(([n]) => n === "entity").length);
  const was = await count();
  await page.evaluate(() => window.__mock.emit());
  await page.waitForTimeout(900);
  assert.equal(await count(), was, "nothing is re-read under the form");
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.waitForFunction((n) => window.__mock.calls.filter(([c]) => c === "entity").length > n, was, { timeout: 5_000 });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("/ and Ctrl+K go to the search box, but Ctrl+K in the markdown editor makes a link", async () => {
  const page = await h.open("/todos");
  await page.getByRole("link", { name: "Line up 10 beta testers" }).first().waitFor({ timeout: 15_000 });
  const search = page.getByLabel("Search events, people and places");
  await page.keyboard.press("/");
  assert.ok(await search.evaluate((el) => el === document.activeElement));
  await page.getByRole("link", { name: "Line up 10 beta testers" }).first().focus();
  await page.keyboard.press("Control+k");
  assert.ok(await search.evaluate((el) => el === document.activeElement));
  await page.goto(`${h.base}/event/new`);
  const box = page.getByLabel("Detail", { exact: true });
  await box.fill("memr", { timeout: 15_000 });
  await box.selectText();
  await box.press("Control+k");
  assert.equal(await box.inputValue(), "[memr](url)");
  assert.ok(await box.evaluate((el) => el === document.activeElement), "focus stays in the editor");
  await page.close();
});

test("the up and down arrows move between the rows of a list", async () => {
  const page = await h.open("/timeline");
  const first = page.locator("[data-row]").first();
  await first.waitFor({ timeout: 15_000 });
  await first.focus();
  const at = () => page.evaluate(() => document.activeElement?.textContent);
  const a = await at();
  await page.keyboard.press("ArrowDown");
  const b = await at();
  assert.notEqual(b, a, "down moves to the next row");
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-row")), true);
  await page.keyboard.press("ArrowUp");
  assert.equal(await at(), a);
  await page.close();
});

test("an event's picture is added, shown and removed where the install keeps pictures", async () => {
  const page = await h.open("/event/ev%3Amove", { mock: { pictures: true } });
  await page.getByRole("button", { name: "Add picture" }).waitFor({ timeout: 15_000 });
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Add picture" }).click();
  await (await chooser).setFiles({ name: "dot.png", mimeType: "image/png", buffer: await png(page) });
  await page.getByRole("button", { name: "Replace picture" }).waitFor();
  await page.getByLabel("Picture", { exact: true }).waitFor();
  page.on("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Remove picture" }).click();
  await page.getByRole("button", { name: "Add picture" }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("pointing at a dot on the graph says what it is", async () => {
  const page = await h.open("/timeline/graph");
  await page.getByRole("button", { name: /^Born, / }).waitFor({ timeout: 15_000 });
  // The quiet dot for "Started school" (1993) has no card: hover it.
  const dot = page.locator('[aria-label^="Started school"] circle').first();
  await dot.hover({ force: true });
  await page.getByRole("tooltip").getByText("Started school").waitFor({ timeout: 3_000 });
  await page.close();
});

test("search suggests while typing; the arrows and Enter open a pick, Enter alone lists every match", async () => {
  const page = await h.open("/todos");
  const box = page.getByLabel("Search events, people and places");
  await box.waitFor({ timeout: 15_000 });
  await box.fill("beta");
  const option = page.getByRole("option", { name: /Line up 10 beta testers/ });
  await option.waitFor({ timeout: 5_000 });
  await box.press("ArrowDown");
  assert.equal(await option.first().getAttribute("aria-selected"), "true");
  await box.press("Enter");
  await page.waitForURL(/\/entry\/todo/, { timeout: 5_000 });
  await box.fill("beta");
  await option.first().waitFor();
  await box.press("Escape");
  await option.first().waitFor({ state: "detached" });
  await box.press("Enter");
  await page.waitForURL(/\/search\?q=beta/, { timeout: 5_000 });
  assert.deepEqual(page.errors, []);
  await page.close();
});
