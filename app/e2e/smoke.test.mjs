// The built web app (dist/, from `npm run build`) served at /next/ as memrd serves it, against a stub /api: the host seam,
// the memrd client and the router work together, and a deep link under /next/ falls back to index.html.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { start, PHONE } from "./helpers.mjs";

const API = {
  config: { mode: "selfhost", version: "9.9.9", name: "Test install" },
  manifest: { lanes: [], span: { from: null, to: null }, chapters: [], counts: { events: 12, needs_date: 0, needs_detail: 0, undated: 0, entities: 34 } },
};

let h;
before(async () => { h = await start("dist", API); });
after(async () => { await h?.close(); });
const openPage = (path, viewport) => h.open(path, { viewport });

test("the front door opens to-dos, with the install's config", async () => {
  const page = await openPage("/next/");
  await page.waitForURL(/\/next\/todos$/, { timeout: 15_000 });
  await page.getByText("Test install").waitFor();
  assert.ok(await page.getByText("v9.9.9").isVisible());
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an address in the old app's form lands on the same place", async () => {
  const page = await openPage("/next/?tab=pages#entity=project%3Aphone-app");
  await page.waitForURL(/\/next\/entry\//, { timeout: 15_000 });
  assert.equal(decodeURIComponent(new URL(page.url()).pathname), "/next/entry/project:phone-app");
  await page.getByText("This entry no longer exists.").waitFor(); // the stub API knows no entries
  await page.close();
});

test("wide screens get a sidebar; following it changes the address and lights the item", async () => {
  const page = await openPage("/next/todos");
  const side = page.getByTestId("sidebar");
  await side.waitFor({ timeout: 15_000 });
  await side.getByRole("link", { name: /Pages/ }).click();
  await page.waitForURL(/\/next\/pages$/);
  assert.equal(await side.getByRole("link", { name: /Pages/ }).getAttribute("aria-current"), "page");
  assert.equal(await page.getByTestId("tabbar").count(), 0);
  await page.close();
});

test("phones get a tab bar instead", async () => {
  const page = await openPage("/next/timeline", PHONE);
  const bar = page.getByTestId("tabbar");
  await bar.waitFor({ timeout: 15_000 });
  assert.equal(await bar.getByRole("link", { name: /Timeline/ }).getAttribute("aria-current"), "page");
  assert.equal(await page.getByTestId("sidebar").count(), 0);
  await bar.getByRole("link", { name: /Graph/ }).click();
  await page.waitForURL(/\/next\/timeline\/graph$/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an unknown address under /next/ still loads the app", async () => {
  const page = await openPage("/next/no/such/screen");
  await page.waitForFunction(() => document.body.innerText.trim().length > 0, null, { timeout: 15_000 });
  assert.deepEqual(page.errors, []);
  await page.close();
});
