// Installable web app in a real browser: the page links a manifest Chrome can parse, the service worker takes control, and
// with the network gone a page load shows the offline page instead of the browser's error.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startHarness } from "./helpers.mjs";

let h;
// prettyUrls: offline.html is redirected, as memr.io's host does; the worker must still answer with it.
before(async () => { h = await startHarness({ prettyUrls: true }); });
after(async () => { await h?.close(); });

test("the manifest parses and the offline page answers navigations without a network", async () => {
  const ctx = await h.browser.newContext();
  try {
    const page = await ctx.newPage();
    await page.goto(h.url);
    const cdp = await ctx.newCDPSession(page);
    const { url, errors } = await cdp.send("Page.getAppManifest");
    assert.match(url, /manifest\.webmanifest$/);
    assert.deepEqual(errors, []);

    // The worker registers after load and claims the page.
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 15000 });
    const cached = await page.evaluate(async () => (await Promise.all((await caches.keys()).map(async (k) => (await (await caches.open(k)).keys()).map((r) => new URL(r.url).pathname)))).flat().sort());
    assert.deepEqual(cached, ["/icon-192.png", "/offline.css", "/offline.html"]); // keyed by the URL asked for

    await ctx.setOffline(true);
    await page.reload();
    await page.getByRole("heading", { name: "You're offline" }).waitFor();
    assert.ok(await page.evaluate(() => getComputedStyle(document.body).display === "grid"), "offline.css applied");

    await ctx.setOffline(false);
    await page.reload();
    await page.locator("header.bar").waitFor();
  } finally { await ctx.close(); }
});
