// Overlay lanes (ext().overlays) against the mock client: the graph draws the shown ones read-only under the person's own,
// and Settings > Lanes adds, hides and removes them. Without the extension neither shows anything.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { start } from "./helpers.mjs";

let h;
before(async () => { h = await start("dist-mock"); });
after(async () => { await h?.close(); });

test("the graph draws the shown overlay lanes apart, and their events open nowhere", async () => {
  const page = await h.open("/timeline/graph", { mock: { overlays: true } });
  await page.getByRole("button", { name: /^Born, / }).waitFor({ timeout: 15_000 });
  const group = page.locator('[aria-label="Overlay lanes (read-only)"]');
  await group.waitFor();
  assert.ok(await page.getByText("Meets · Club").count() > 0, "the row has its name");
  const final = page.locator('[aria-label^="The final, "]');
  await final.waitFor();
  assert.equal(await page.locator('[aria-label^="A moment, "]').count(), 0, "a lane not added is not drawn");
  const at = await final.boundingBox();
  await page.mouse.click(at.x + 6, at.y + at.height - 4);
  const tip = page.getByRole("tooltip");
  await tip.getByText("The final").waitFor({ timeout: 5_000 });
  const [tipBox, rowBox] = [await tip.boundingBox(), await page.getByRole("button", { name: /^Meets · Club/ }).boundingBox()];
  assert.ok(tipBox.y + tipBox.height <= rowBox.y, "what it says does not cover the row");
  // moving the graph puts it away
  await page.mouse.move(at.x, rowBox.y - 60);
  await page.mouse.wheel(0, -100);
  await tip.waitFor({ state: "detached", timeout: 5_000 });
  // and so does a zoom from its button
  await page.getByRole("button", { name: "Fit" }).click();
  // once the graph has come to rest there: a click on where it was a moment ago hits nothing
  let again = await final.boundingBox();
  for (let still = 0; still < 3;) {
    await page.waitForTimeout(100);
    const next = await final.boundingBox();
    still = next.x === again.x && next.y === again.y ? still + 1 : 0;
    again = next;
  }
  await page.mouse.click(again.x + 6, again.y + again.height - 4);
  await tip.getByText("The final").waitFor({ timeout: 5_000 });
  await page.getByRole("button", { name: "Zoom out" }).focus();
  await page.keyboard.press("Enter");
  await tip.waitFor({ state: "detached", timeout: 5_000 });
  assert.ok(new URL(page.url()).pathname.endsWith("/timeline/graph"), `stays on the graph: ${page.url()}`);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("no overlays from the host: no overlay row and no section in Settings", async () => {
  const page = await h.open("/timeline/graph");
  await page.getByRole("button", { name: /^Born, / }).waitFor({ timeout: 15_000 });
  assert.equal(await page.locator('[aria-label="Overlay lanes (read-only)"]').count(), 0);
  await page.goto(h.base + "/settings?tab=lanes");
  await page.getByRole("list", { name: "Lanes" }).waitFor({ timeout: 15_000 });
  assert.equal(await page.getByRole("region", { name: "Overlay lanes" }).count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("Settings > Lanes adds, hides and removes overlay lanes", async () => {
  const page = await h.open("/settings?tab=lanes", { mock: { overlays: true } });
  const region = page.getByRole("region", { name: "Overlay lanes" });
  await region.waitFor({ timeout: 15_000 });
  const added = region.getByRole("list", { name: "Overlay lanes added" });
  await added.getByRole("listitem", { name: "Meets (Club)" }).waitFor();
  await region.getByRole("button", { name: "Add Moments" }).click();
  await added.getByRole("listitem", { name: "Moments (Archive)" }).waitFor();
  assert.equal(await region.getByRole("list", { name: "Overlay lanes on offer" }).count(), 0, "nothing left on offer");
  // reorder: Moments goes first
  await region.getByRole("button", { name: "Move Moments up" }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('[aria-label="Overlay lanes added"] [role="listitem"]')].map((e) => e.getAttribute("aria-label"))[0] === "Moments (Archive)");
  await region.getByRole("button", { name: "Hide Meets" }).click();
  await region.getByRole("button", { name: "Show Meets" }).waitFor();
  await region.getByRole("button", { name: "Remove Moments" }).click();
  await region.getByRole("list", { name: "Overlay lanes on offer" }).getByRole("listitem", { name: "Moments (Archive)" }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.close();
});
