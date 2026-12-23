// The built web app (dist/, from `npm run build`) served at / as memrd serves it, against a stub /api: the host seam,
// the memrd client and the router work together, and a deep link falls back to index.html.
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
  const page = await openPage("/");
  await page.waitForURL(/\/todos$/, { timeout: 15_000 });
  await page.getByText("Test install").waitFor();
  assert.ok(await page.getByText("v9.9.9").isVisible());
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an address in the old app's form lands on the same place", async () => {
  const page = await openPage("/?tab=pages#entity=project%3Aphone-app");
  await page.waitForURL(/\/entry\//, { timeout: 15_000 });
  assert.equal(decodeURIComponent(new URL(page.url()).pathname), "/entry/project:phone-app");
  await page.getByText("This entry no longer exists.").waitFor(); // the stub API knows no entries
  await page.close();
});

test("wide screens get a sidebar; following it changes the address and lights the item", async () => {
  const page = await openPage("/todos");
  const side = page.getByTestId("sidebar");
  await side.waitFor({ timeout: 15_000 });
  await side.getByRole("tab", { name: /Notes/ }).click();
  await page.waitForURL(/\/notes$/);
  assert.equal(await side.getByRole("tab", { name: /Notes/ }).getAttribute("aria-selected"), "true");
  assert.equal(await page.getByTestId("tabbar").count(), 0);
  // a narrow rail: each label under its icon
  const rail = await side.boundingBox();
  assert.ok(rail.width <= 100, `the sidebar is ${rail.width} wide`);
  const tab = await side.getByRole("tab", { name: /Settings/ }).boundingBox();
  assert.ok(tab.x >= rail.x && tab.x + tab.width <= rail.x + rail.width + 1, "the longest label fits");
  await page.close();
});

test("phones get a tab bar instead", async () => {
  const page = await openPage("/timeline", PHONE);
  const bar = page.getByTestId("tabbar");
  await bar.waitFor({ timeout: 15_000 });
  assert.equal(await bar.getByRole("tab", { name: /Timeline/ }).getAttribute("aria-selected"), "true");
  assert.equal(await page.getByTestId("sidebar").count(), 0);
  // the graph is Timeline's other view, so Timeline stays lit on it
  await page.getByRole("group", { name: "Timeline view" }).getByRole("button", { name: "Graph" }).click();
  await page.waitForURL(/\/timeline\/graph$/);
  assert.equal(await bar.getByRole("tab", { name: /Timeline/ }).getAttribute("aria-selected"), "true");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an unknown address still loads the app", async () => {
  const page = await openPage("/no/such/screen");
  await page.waitForFunction(() => document.body.innerText.trim().length > 0, null, { timeout: 15_000 });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the app is installable: a manifest, icons and the service worker at the base path", async () => {
  const page = await h.open("/notes/project%3Aacme");
  await page.waitForFunction(() => document.querySelector('link[rel="manifest"]'), null, { timeout: 15_000 });
  const links = await page.evaluate(() => [...document.querySelectorAll('link[rel="manifest"], link[rel="apple-touch-icon"]')].map((l) => l.getAttribute("href")));
  assert.deepEqual(links, ["/manifest.webmanifest", "/apple-touch-icon.png"]);
  const manifest = await page.evaluate(() => fetch("/manifest.webmanifest").then((r) => r.json()));
  assert.equal(manifest.name, "memr");
  // localhost is a secure context: the worker registers, with the whole app as its scope
  const scope = await page.evaluate(() => navigator.serviceWorker.ready.then((r) => new URL(r.scope).pathname));
  assert.equal(scope, "/");
  assert.equal(await page.evaluate(() => fetch("/offline.html").then((r) => r.status)), 200);
  await page.close();
});
