// Settings: lanes against the mock client (e2e/mock; dist-mock/), and the self-hosted tabs against a stub memrd (dist/).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { start } from "./helpers.mjs";

const UPDATES = {
  current: "9.9.9", latest: "9.10.0", update_available: true, checked_at: Math.floor(Date.now() / 1000) - 600, check_error: null, auto: false,
  upgrader: { configured: false, available: false, busy: false, last: null },
};
let mock, stub;
before(async () => {
  mock = await start("dist-mock");
  stub = await start("dist", {
    config: { mode: "selfhost", version: "9.9.9", name: "Test install", sign_in: true },
    lanes: [{ key: "life", label: "Life", color: null, position: 0, hidden: false, builtin: true }],
    updates: UPDATES,
    connect: { token: "tok-123" },
    memrio: { state: "none", available: true, pending: null, plan: null, tunnel: false, expires: null, error: null },
  });
});
after(async () => { await mock?.close(); await stub?.close(); });

test("lanes are added, renamed, hidden and reordered, and the list follows", async () => {
  const page = await mock.open("/settings");
  const list = page.getByRole("list", { name: "Lanes" });
  await list.getByRole("listitem").first().waitFor({ timeout: 15_000 });
  await page.getByLabel("Name of the new lane").fill("Gifts");
  await page.getByRole("button", { name: "Add lane" }).click();
  await list.getByRole("listitem", { name: "Gifts" }).waitFor();
  const travel = page.getByLabel("Name of lane travel");
  await travel.fill("Trips");
  await travel.press("Enter");
  await list.getByRole("listitem", { name: "Trips" }).waitFor();
  await list.getByRole("listitem", { name: "Trips" }).getByRole("button", { name: "Hide" }).click();
  await list.getByRole("listitem", { name: "Trips" }).getByRole("button", { name: "Show" }).waitFor();
  await list.getByRole("listitem", { name: "Life" }).getByRole("button", { name: "Move Life down" }).click();
  await page.waitForFunction(() => document.querySelectorAll('[aria-label="Lanes"] [role="listitem"]')[0]?.getAttribute("aria-label") === "Education");
  // A built-in lane can't be deleted: no button for it.
  assert.equal(await list.getByRole("listitem", { name: "Life" }).getByRole("button", { name: "Delete" }).count(), 0);
  page.on("dialog", (d) => d.accept());
  await list.getByRole("listitem", { name: "Gifts" }).getByRole("button", { name: "Delete" }).click();
  await list.getByRole("listitem", { name: "Gifts" }).waitFor({ state: "detached" });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a self-hosted install's About shows the version, a newer one, and the commands when there is no updater", async () => {
  const page = await stub.open("/settings?tab=about");
  await page.getByRole("heading", { name: "memr self-hosted" }).waitFor({ timeout: 15_000 });
  await page.getByText("Version 9.9.9", { exact: true }).waitFor();
  await page.getByText(/9\.10\.0/).first().waitFor();
  assert.ok(await page.getByText("Upgrade by hand.", { exact: false }).isVisible());
  await page.waitForFunction(() => document.querySelector('input[aria-label="Name of this install"]')?.value === "Test install");
  assert.deepEqual(page.errors, []);
  // an install with sign-in (it has an access token) offers Sign out, which ends the session and goes to the sign-in page
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL(/\/login$/, { timeout: 15_000 });
  await page.close();
});

test("Connect gives the address and the token; the tabs switch by address", async () => {
  const page = await stub.open("/settings");
  await page.getByRole("group", { name: "Settings" }).getByRole("button", { name: "Connect" }).click({ timeout: 15_000 });
  await page.waitForURL(/\?tab=connect$/);
  await page.getByText("tok-123", { exact: true }).waitFor();
  assert.ok(await page.getByText(`${stub.base}/mcp`, { exact: true }).isVisible());
  await page.getByRole("group", { name: "Settings" }).getByRole("button", { name: "memr.io" }).click();
  await page.getByText("Not connected to memr.io.").waitFor();
  assert.ok(await page.getByRole("button", { name: "Connect to memr.io" }).isVisible());
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a deployment's own tab, built in with MEMR_HOST_TABS, shows in Settings with the app's pieces", async () => {
  const page = await mock.open("/settings?tab=example");
  await page.getByText("From the deployment").waitFor({ timeout: 15_000 });
  assert.equal(await page.getByRole("heading", { name: "From the deployment" }).count(), 1);
  // a tab with `when` shows only when it resolves true
  const tabs = page.getByRole("group", { name: "Settings" });
  await tabs.getByRole("button", { name: "Shown when asked" }).waitFor();
  assert.equal(await tabs.getByRole("button", { name: "Hidden when asked" }).count(), 0);
  await page.close();
});

test("a deployment's gate (HostGate) is drawn before the app, which starts once the gate lets it through", async () => {
  const page = await mock.open("/todos", { mock: { gate: true } });
  const gate = page.getByRole("button", { name: "Sign in (the deployment's gate)" });
  await gate.waitFor({ timeout: 15_000 });
  assert.equal(await page.getByRole("heading", { name: /Ready to start/ }).count(), 0, "the app has not started behind the gate");
  assert.equal(await page.evaluate(() => (window.__mock?.calls ?? []).length), 0, "no data was asked for before the gate opened");
  await gate.click();
  await page.getByRole("heading", { name: /Ready to start/ }).waitFor({ timeout: 15_000 });
  assert.deepEqual(page.errors, []);
  await page.close();
});
