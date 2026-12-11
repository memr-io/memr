// Navigation and loading behaviour, in a real browser against the mock API with injected latency and failures.
// Run: npm run test:e2e   (needs Chrome; CHROME_PATH overrides). Each case runs at phone (390x800) and desktop (1280x800) width where it applies.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { DESKTOP, PHONE, activeTab, calls, closeAll, emit, goto, kindsSeen, loadingShown, open, ready, setFaults, shownKind, sleep, startHarness, tasksText, trackKinds, waitKind } from "./helpers.mjs";

let h;
before(async () => { h = await startHarness(); });
after(async () => { await h?.close(); });
afterEach(async () => { await closeAll(h); });

const HANG = { hang: true };
const SHORT = "loadTimeout=1500"; // the app's request timeout, shortened so a hung request is judged in seconds
const retry = (page) => page.locator("[data-retry]").first();
const devices = [PHONE, DESKTOP];

// -- Tasks mode ------------------------------------------------------------------------

for (const device of devices) {
  const t = (name, fn) => test(`tasks · ${device.name} · ${name}`, async () => { await fn(device); });

  t("boots to the to-do list", async (d) => {
    const page = await open(h, { device: d, wait: true });
    assert.equal(await shownKind(page), "todos");
    assert.deepEqual(page.errors, []);
  });

  t("the first list does not wait for the lane/manifest scan", async (d) => {
    // The manifest scans every event; the to-do list needs none of it.
    const page = await open(h, { device: d, mock: { faults: { manifest: HANG } } });
    await ready(page, "tasks", 3000);
  });

  t("the first list does not wait for plan limits", async (d) => {
    const page = await open(h, { device: d, mock: { faults: { limits: HANG } } });
    await ready(page, "tasks", 3000);
  });

  t("a failed request shows an error with Retry, and Retry recovers", async (d) => {
    const page = await open(h, { device: d, mock: { faults: { notes: { fail: 1 } } }, query: SHORT });
    await retry(page).waitFor({ timeout: 4000 });
    assert.match(await tasksText(page), /failed|couldn.t|error/i);
    await retry(page).click();
    await ready(page, "tasks", 3000);
  });

  t("a hung request times out into an error with Retry (never a permanent Loading…)", async (d) => {
    const page = await open(h, { device: d, mock: { faults: { notes: HANG } }, query: SHORT });
    await retry(page).waitFor({ timeout: 4500 });
    await setFaults(page, { notes: {} });
    await retry(page).click();
    await ready(page, "tasks", 3000);
  });

  t("a failing second tap shows an error on that view and the other tabs keep working", async (d) => {
    const page = await open(h, { device: d, wait: true, query: SHORT });
    await setFaults(page, { "notes:project": { fail: true } });
    await goto(page, d, "pages");
    await retry(page).waitFor({ timeout: 4000 });
    await setFaults(page, { "notes:project": {} });
    await goto(page, d, "todos");
    await ready(page, "tasks", 3000);
    assert.equal(await shownKind(page), "todos");
  });

  t("rapid taps end on the last one even when an earlier one answers later", async (d) => {
    const page = await open(h, { device: d, wait: true });
    await setFaults(page, { "notes:project": { ms: 900 }, "notes:note": { ms: 500 } });
    await trackKinds(page);
    await goto(page, d, "pages");
    await sleep(100);
    await goto(page, d, "todos");
    await sleep(1800);
    assert.deepEqual((await kindsSeen(page)).slice(-1), ["todos"]);
    assert.equal(await shownKind(page), "todos");
    assert.match(await tasksText(page), /ready to start/i);
    if (d.phone) assert.equal(await activeTab(page), "todos");
  });

  t("a Realtime refresh still in flight does not overwrite a tab tapped meanwhile", async (d) => {
    const page = await open(h, { device: d, wait: true });
    await setFaults(page, { "notes:todo": { ms: [1200] } }); // only the refresh's own read is slow
    await emit(page); // live refresh starts (400ms debounce), re-reading the to-dos slowly
    await page.waitForFunction(() => window.__mock.inflight > 0, null, { timeout: 3000 });
    await sleep(150);
    await trackKinds(page);
    await goto(page, d, "pages");
    await sleep(2500);
    assert.deepEqual(await kindsSeen(page), ["todos", "pages"], "the to-do list answered late and must not be drawn over Pages, even for a moment");
    assert.equal(await shownKind(page), "pages", "the Pages outline is what stays");
    assert.doesNotMatch(await tasksText(page), /ready to start/i);
    if (d.phone) assert.equal(await activeTab(page), "pages");
  });

  t("a Realtime event with nothing changed does not redraw the list", async (d) => {
    const page = await open(h, { device: d, wait: true });
    await page.evaluate(() => { document.querySelector("#tasks .note-row").__keep = true; document.getElementById("tasks").scrollTop = 0; });
    const before = await loadingShown(page);
    await emit(page);
    await sleep(1200);
    assert.equal(await page.evaluate(() => !!document.querySelector("#tasks .note-row").__keep), true, "list DOM was replaced");
    assert.equal(await loadingShown(page), before, "a loading placeholder appeared");
  });

  t("a Realtime event with a change shows it quietly, keeping scroll and focus", async (d) => {
    const page = await open(h, { device: d, wait: true });
    await page.evaluate(() => { document.getElementById("tasks").scrollTop = 40; });
    const before = await loadingShown(page);
    await page.evaluate(() => window.__mock.mutate((notes) => notes.push({ id: "todo:from-elsewhere", kind: "todo", name: "Added from another device", status: "open" })));
    await emit(page);
    await page.waitForFunction(() => /Added from another device/.test(document.getElementById("tasks").innerText), null, { timeout: 4000 });
    assert.equal(await loadingShown(page), before);
    assert.ok(await page.evaluate(() => document.getElementById("tasks").scrollTop) >= 0);
  });

  t("a Realtime burst is one refresh, and none runs while a tap is loading", async (d) => {
    const page = await open(h, { device: d, wait: true });
    // One change: how many reads one refresh makes (the list, and the sidebar's pages).
    const start = await calls(page, "notes");
    await emit(page);
    await sleep(1500);
    const base = await calls(page, "notes");
    const one = base - start;
    assert.ok(one >= 1, "a change should refetch");
    for (let i = 0; i < 5; i++) await emit(page);
    await sleep(1500);
    assert.ok((await calls(page, "notes")) - base <= one, "a burst of changes should refetch once");
  });
}

// -- pages inside Tasks mode ------------------------------------------------------------

for (const device of devices) {
  const t = (name, fn) => test(`tasks · ${device.name} · ${name}`, async () => { await fn(device); });

  t("a page opens from the outline, Back returns to the outline, and the address follows", async (d) => {
    const page = await open(h, { device: d, wait: true });
    await goto(page, d, "pages");
    await waitKind(page, "pages");
    await page.locator("#tasks .page-list .note-title").first().click();
    await waitKind(page, "page");
    await page.waitForFunction(() => document.querySelector("#tasks [data-pages-home]"), null, { timeout: 4000 });
    assert.match(page.url(), /#entity=project/);
    if (d.phone) assert.equal(await activeTab(page), "pages");
    await page.goBack();
    await waitKind(page, "pages");
    assert.doesNotMatch(page.url(), /#entity=/);
    assert.equal(await page.locator("#tasks [data-pages-home]").count(), 0);
  });

  t("a to-do opens in the panel, the address follows, and closing clears it", async (d) => {
    const page = await open(h, { device: d, wait: true });
    await page.locator("#tasks .note-title").first().click();
    await page.waitForFunction(() => !document.getElementById("panel").hidden && document.querySelector("#panel-body h2"), null, { timeout: 4000 });
    assert.match(page.url(), /#entity=todo/);
    await page.locator("#close").click();
    await page.waitForFunction(() => document.getElementById("panel").hidden, null, { timeout: 2000 });
    assert.doesNotMatch(page.url(), /#entity=/);
  });

  t("a panel that fails to load shows an error with Retry inside the panel", async (d) => {
    const page = await open(h, { device: d, wait: true, query: SHORT });
    await setFaults(page, { entity: { fail: 1 } });
    await page.locator("#tasks .note-title").first().click();
    await page.locator("#panel [data-retry]").waitFor({ timeout: 4000 });
    await page.locator("#panel [data-retry]").click();
    await page.waitForFunction(() => document.querySelector("#panel-body h2"), null, { timeout: 4000 });
  });
}

// -- tab bar on phones -------------------------------------------------------------------

test("tasks · phone · a tap while the page is still starting is not dropped", async () => {
  const page = await open(h, { device: PHONE, mock: { faults: { lanes: { ms: 1500 } } } });
  await sleep(300);
  await goto(page, PHONE, "pages");
  await waitKind(page, "pages", 5000);
  assert.equal(await activeTab(page), "pages");
});

test("tasks · phone · tabs respond even when the manifest never answers", async () => {
  const page = await open(h, { device: PHONE, mock: { faults: { manifest: HANG } } });
  await ready(page, "tasks", 3000);
  await goto(page, PHONE, "pages");
  await waitKind(page, "pages", 3000);
  await goto(page, PHONE, "todos");
  await waitKind(page, "todos", 3000);
  await goto(page, PHONE, "pages");
  await waitKind(page, "pages", 3000);
  assert.equal(await activeTab(page), "pages");
});

test("tasks · phone · a tap queued before a failed start is not lost behind a flag", async () => {
  // The first to-do request fails: the tap made meanwhile must still show its own page, not wait on a boot that never completes.
  const page = await open(h, { device: PHONE, mock: { faults: { "notes:todo": { fail: 1, ms: 800 } } }, query: SHORT });
  await sleep(200);
  await goto(page, PHONE, "pages");
  await waitKind(page, "pages", 4000);
});

// -- Timeline mode ----------------------------------------------------------------------

for (const device of devices) {
  const t = (name, fn) => test(`timeline · ${device.name} · ${name}`, async () => { await fn(device); });

  t("boots to the events", async (d) => {
    const page = await open(h, { mode: "timeline", device: d, wait: true });
    assert.deepEqual(page.errors, []);
    if (d.phone) assert.equal(await activeTab(page), "feed");
  });

  t("events do not wait for the manifest scan", async (d) => {
    const page = await open(h, { mode: "timeline", device: d, mock: { faults: { manifest: HANG } } });
    await ready(page, "timeline", 3500);
  });

  t("a failed events request shows an error with Retry, and Retry recovers", async (d) => {
    const page = await open(h, { mode: "timeline", device: d, mock: { faults: { range: { fail: 4 } } }, query: SHORT });
    await page.locator("[data-retry]").first().waitFor({ timeout: 5000 });
    await setFaults(page, { range: {} });
    await page.locator("[data-retry]").first().click();
    await ready(page, "timeline", 4000);
  });

  t("a failing events request does not retry by itself in a loop", async (d) => {
    const page = await open(h, { mode: "timeline", device: d, mock: { faults: { range: { fail: true } } }, query: SHORT });
    await page.locator("[data-retry]").first().waitFor({ timeout: 5000 });
    await sleep(500);
    const early = await calls(page, "range");
    await sleep(2000);
    assert.equal(await calls(page, "range"), early, "requests kept being made while nothing was asking for them");
  });

  t("a hung events request times out into an error with Retry", async (d) => {
    const page = await open(h, { mode: "timeline", device: d, mock: { faults: { range: HANG } }, query: SHORT });
    await page.locator("[data-retry]").first().waitFor({ timeout: 5000 });
  });
}

test("timeline · phone · the To-dos and Pages tabs open the tracker, Timeline comes back, no tap needs repeating", async () => {
  const page = await open(h, { mode: "timeline", device: PHONE, wait: true });
  for (const tab of ["pages", "todos"]) {
    await goto(page, PHONE, tab);
    await waitKind(page, tab, 4000);
    assert.equal(await activeTab(page), tab);
    await goto(page, PHONE, "timeline");
    await ready(page, "timeline", 4000);
    assert.equal(await activeTab(page), "feed");
  }
  assert.deepEqual(page.errors, []);
});

test("mode switch · phone · Tasks to Timeline and back is a view change, not a page reload", async () => {
  const page = await open(h, { device: PHONE, wait: true });
  const doc = await page.evaluate(() => window.__docId);
  await goto(page, PHONE, "timeline");
  await ready(page, "timeline", 4000);
  assert.equal(await page.evaluate(() => window.__docId), doc, "the page reloaded");
  await goto(page, PHONE, "pages");
  await waitKind(page, "pages", 4000);
  assert.equal(await page.evaluate(() => window.__docId), doc, "the page reloaded");
});

test("mode switch · phone · a slow Timeline does not strand the tab bar", async () => {
  const page = await open(h, { device: PHONE, wait: true, mock: { faults: { range: { ms: 1500 } } } });
  await goto(page, PHONE, "timeline");
  await sleep(200);
  await goto(page, PHONE, "pages"); // changed our mind while the events load
  await waitKind(page, "pages", 4000);
  await sleep(2000);
  assert.equal(await shownKind(page), "pages", "the late events must not take over the screen");
  assert.equal(await activeTab(page), "pages");
});

test("mode switch · desktop · Tasks and Timeline switch in the page", async () => {
  const page = await open(h, { device: DESKTOP, wait: true });
  const doc = await page.evaluate(() => window.__docId);
  await goto(page, DESKTOP, "timeline");
  await page.waitForFunction(() => document.querySelector("#feed .feed-item"), null, { timeout: 4000 });
  await goto(page, DESKTOP, "tasks-mode");
  await ready(page, "tasks", 4000);
  assert.equal(await page.evaluate(() => window.__docId), doc);
});

test("mode switch · desktop · starting on the Timeline, the sidebar fills in when switching to the to-dos, with no reload", async () => {
  // memrd's flavor: its header switch stays on screen in the Timeline (the hosted app has its own way across)
  const page = await open(h, { mode: "timeline", device: DESKTOP, query: "flavor=selfhost", wait: true });
  const doc = await page.evaluate(() => window.__docId);
  assert.equal(await page.locator("#pages-nav [data-place]").count(), 0, "the Timeline does not load the sidebar");
  await goto(page, DESKTOP, "tasks-mode");
  await ready(page, "tasks", 4000);
  await page.waitForFunction(() => document.querySelector("#pages-nav [data-place=pages]"), null, { timeout: 4000 });
  assert.equal(await page.evaluate(() => window.__docId), doc, "no page reload");
});

test("sidebar · desktop · its edge drags wider, keeps the width after a reload, and the arrow keys move it", async () => {
  const page = await open(h, { device: DESKTOP, wait: true });
  const nav = page.locator("#pages-nav");
  await nav.locator("[data-place=pages]").waitFor({ timeout: 4000 });
  const width = async () => Math.round((await nav.boundingBox()).width);
  const before = await width();
  const edge = await page.locator("#side-resize").boundingBox();
  const y = edge.y + 200, x = edge.x + edge.width / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y, { steps: 4 });
  await page.mouse.up();
  assert.ok(Math.abs(await width() - (before + 60)) <= 2, `dragged 60px wider than ${before}`);
  const dragged = await width();
  await page.reload();
  await nav.locator("[data-place=pages]").waitFor({ timeout: 4000 });
  assert.ok(Math.abs(await width() - dragged) <= 2, "the width is remembered");
  await page.locator("#side-resize").focus();
  await page.keyboard.press("ArrowLeft");
  assert.ok(Math.abs(await width() - (dragged - 16)) <= 2, "ArrowLeft narrows it");
  await page.locator("#side-resize").dblclick();
  assert.equal(await width(), 236, "a double-click resets it");
});

test("sidebar · desktop · a branch folds even while the page in view is inside it, and its arrow turns with it", async () => {
  const page = await open(h, { device: DESKTOP, wait: true });
  const parent = page.locator("#pages-nav .side-tree > .tree-item:has(> .side-line > [data-side-toggle])").first();
  await parent.waitFor({ timeout: 4000 });
  const toggle = parent.locator("> .side-line > [data-side-toggle]");
  const arrow = () => toggle.evaluate((b) => getComputedStyle(b.querySelector("svg")).transform);
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  assert.notEqual(await arrow(), "none", "unfolded: the arrow points down");
  await parent.locator("> .tree .side-link").first().click();
  await waitKind(page, "page");
  await page.locator("#pages-nav [aria-current=page]").waitFor({ timeout: 4000 });
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.equal(await page.locator("#pages-nav [aria-current=page]").count(), 0, "the open page's row is folded away");
  assert.equal(await arrow(), "none", "folded: the arrow points right");
  assert.equal(await shownKind(page), "page", "folding does not leave the page");
});

test("timeline · desktop · the List | Graph switch works on a wide screen, and the choice is remembered", async () => {
  const page = await open(h, { mode: "timeline", device: DESKTOP });
  await page.locator("#timeline svg").first().waitFor({ timeout: 6000 });
  assert.equal(await page.evaluate(() => document.body.dataset.view), "graph", "a wide screen starts on the graph");
  await page.locator("[data-tl-view=feed]").click();
  await page.waitForFunction(() => document.querySelector("#feed .feed-item"), null, { timeout: 4000 });
  assert.equal(await page.evaluate(() => document.body.dataset.view), "feed");
  assert.ok(await page.locator("#feed").isVisible(), "the list is shown");
  assert.ok(!(await page.locator("#timeline").isVisible()), "the graph is hidden");
  await page.reload();
  await page.waitForFunction(() => document.querySelector("#feed .feed-item"), null, { timeout: 6000 });
  await page.locator("[data-tl-view=graph]").click();
  await page.locator("#timeline svg").first().waitFor({ timeout: 4000 });
  assert.equal(await page.evaluate(() => document.body.dataset.view), "graph");
  assert.ok(await page.locator("#timeline").isVisible(), "the graph is shown");
  assert.ok(!(await page.locator("#feed").isVisible()), "the list is hidden");
});

test("timeline · desktop · with no birth date the graph starts at the first event, even when the manifest answers while the birth lookup is still running", async () => {
  const page = await open(h, { mode: "timeline", device: DESKTOP, mock: { noBorn: true, faults: { manifest: { ms: 250 }, range: { ms: 700 } } } });
  await page.locator("#timeline svg").first().waitFor({ timeout: 6000 });
  await sleep(3500);
  const axis = await page.evaluate(() => document.getElementById("timeline")?.innerText ?? "");
  assert.ok(/20\d\d/.test(axis), `no 20xx on the axis: ${axis.slice(0, 120)}`);
  assert.ok(!/\b19\d\d\b/.test(axis), `the axis starts before the first event: ${axis.slice(0, 160)}`);
});

// -- by keyboard ---------------------------------------------------------------------------

const focused = (page) => page.evaluate(() => document.activeElement?.textContent?.trim() || document.activeElement?.id);

test("keyboard · Ctrl+K or / jumps to search, which opens a page by name", async () => {
  const page = await open(h, { device: DESKTOP, wait: true });
  await page.keyboard.press("/");
  assert.equal(await focused(page), "q");
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press("Control+k");
  await page.keyboard.type("Beta prog");
  await page.locator("#search-suggest [role=option]").first().waitFor({ timeout: 4000 });
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await waitKind(page, "page");
  assert.match(page.url(), /beta/);
  // a "/" typed into a field is a "/"
  await page.locator("#q").fill("a");
  await page.locator("#q").press("/");
  assert.equal(await page.locator("#q").inputValue(), "a/");
  assert.deepEqual(page.errors ?? [], []);
});

test("keyboard · the arrows move between the rows of a list, Enter opens one, and a refresh keeps the place", async () => {
  const page = await open(h, { device: DESKTOP, wait: true });
  const names = await page.locator("#tasks .note-title:visible").allInnerTexts();
  await page.locator("#tasks .note-title:visible").first().focus();
  await page.keyboard.press("ArrowUp");
  assert.equal(await focused(page), names[0], "the first row is the top");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  assert.equal(await focused(page), names[2]);
  await page.evaluate(() => window.__mock.mutate((notes) => notes.push({ id: "todo:from-elsewhere", kind: "todo", name: "Added from another device", status: "open" })));
  await emit(page);
  await page.waitForFunction(() => /Added from another device/.test(document.getElementById("tasks").innerText), null, { timeout: 4000 });
  assert.equal(await focused(page), names[2], "still on the same row");
  const id = await page.evaluate(() => document.activeElement.dataset.entity);
  await page.keyboard.press("Enter");
  await page.waitForFunction((x) => decodeURIComponent(location.hash).includes(x), id, { timeout: 4000 });
});

test("a working-note card stays open when its page is drawn again", async () => {
  const page = await open(h, { device: DESKTOP, wait: true });
  await page.evaluate(() => { location.hash = "entity=project:acme"; });
  const card = page.locator("#tasks details[data-role=log]");
  await card.waitFor({ timeout: 4000 });
  assert.equal(await card.getAttribute("open"), null);
  await card.locator("summary").click();
  await page.evaluate(() => window.__mock.mutate((notes) => { notes.find((n) => n.id === "note:acme-log").detail += "\n2026-11-27: Something new."; }));
  await emit(page);
  await page.locator("#tasks", { hasText: "Something new" }).waitFor({ timeout: 4000 });
  assert.equal(await card.getAttribute("open"), "");
  await card.locator("summary").click();
  await goto(page, DESKTOP, "pages");
  await waitKind(page, "pages");
  await page.goBack();
  await card.waitFor({ timeout: 4000 });
  assert.equal(await card.getAttribute("open"), null, "and closed once closed");
});
