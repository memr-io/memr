// The timeline graph against the mock client (e2e/mock; dist-mock/): it draws, opens an event, and pans and zooms.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { PHONE, start } from "./helpers.mjs";

let h;
before(async () => { h = await start("dist-mock"); });
after(async () => { await h?.close(); });

const ticks = (page) => page.$$eval('[aria-label^="Timeline graph"] div[dir="auto"]', (els) => els.map((e) => e.textContent).filter((t) => /^\d{4}$/.test(t)));

test("the graph fits the life, with cards for the milestones, and a card opens its event", async () => {
  const page = await h.open("/timeline/graph");
  const born = page.getByRole("button", { name: /^Born, / });
  await born.waitFor({ timeout: 15_000 });
  assert.ok(await page.getByRole("button", { name: /^First job, / }).isVisible());
  const years = await ticks(page);
  assert.ok(years.includes("1990") && years.includes("2020"), `fits the life: ${years}`);
  await page.getByText("today").waitFor();
  // the cards come in time order, so Tab goes through the life from the start
  const dates = await page.getByRole("button", { name: /, \d{4}(-\d{2})*$/ }).evaluateAll((els) => els.map((e) => e.getAttribute("aria-label").split(", ").pop()));
  assert.ok(dates.length >= 2, `cards: ${dates}`);
  assert.deepEqual(dates, [...dates].sort(), `cards in time order: ${dates}`);
  await page.getByRole("button", { name: /^First job, / }).click();
  await page.waitForURL(/\/event\/ev(%3A|:)first-job$/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an event's picture shows on its card", async () => {
  const px = "data:image/gif;base64,R0lGODlhAQABAIAAAP8AAP///ywAAAAAAQABAAACAkQBADs=";
  const page = await h.open("/timeline/graph", { mock: { events: [{ id: "ev:cat", title: "Adopted a cat", start: "2000-05-01", importance: 9, summary: "A gray one", meta: { picture: { path: px, mime: "image/gif", bytes: 43 } } }] } });
  const card = page.getByRole("button", { name: /^Adopted a cat, / });
  await card.locator("img").waitFor({ state: "attached", timeout: 15_000 });
  assert.ok(await card.getByText("A gray one").isVisible());
  assert.equal(await page.getByRole("button", { name: /^First job, / }).locator("img").count(), 0);
  // the picture is a square under the date, which has the card's whole width
  const [date, pic, all] = await Promise.all([card.getByText("1 May 2000"), card.locator("img"), card].map((l) => l.boundingBox()));
  assert.ok(pic.y >= date.y + date.height - 1 && date.width > all.width - 30, `date ${JSON.stringify(date)}, picture ${JSON.stringify(pic)}`);
  assert.ok(pic.height >= 28 && Math.abs(pic.width - pic.height) < 1 && pic.y + pic.height <= all.y + all.height, JSON.stringify(pic));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("zoom and drag move the window, and Fit brings the whole life back", async () => {
  const page = await h.open("/timeline/graph");
  await page.getByRole("button", { name: /^Born, / }).waitFor({ timeout: 15_000 });
  const before = await ticks(page);
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  const zoomed = await ticks(page);
  assert.notDeepEqual(zoomed, before, "zooming changes the axis");
  // Drag to the right: earlier years come into view.
  const box = await page.locator('[aria-label^="Timeline graph"]').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 40);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 200, box.y + box.height - 40, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(([sel, was]) => { // it glides on first
    const years = [...document.querySelectorAll(sel)].map((e) => e.textContent).filter((t) => /^\d{4}$/.test(t));
    return years.length && Number(years[0]) < Number(was);
  }, ['[aria-label^="Timeline graph"] div[dir="auto"]', zoomed[0]], { timeout: 5_000 });
  const dragged = await ticks(page);
  assert.ok(Number(dragged[0]) < Number(zoomed[0]), `dragging right shows earlier years: ${zoomed[0]} → ${dragged[0]}`);
  await page.getByRole("button", { name: "Fit" }).click();
  assert.deepEqual(await ticks(page), before);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the wheel zooms on the web, and a phone gets the graph too", async () => {
  const page = await h.open("/timeline/graph");
  await page.getByRole("button", { name: /^Born, / }).waitFor({ timeout: 15_000 });
  const before = await ticks(page);
  const box = await page.locator('[aria-label^="Timeline graph"]').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -600);
  await page.waitForTimeout(200);
  assert.notDeepEqual(await ticks(page), before);
  await page.close();
  const phone = await h.open("/timeline/graph", { viewport: PHONE });
  await phone.getByRole("button", { name: /^Born, / }).waitFor({ timeout: 15_000 });
  assert.deepEqual(phone.errors, []);
  await phone.close();
});

// Two fingers on the graph, through CDP: they start `gap` apart either side of (x, y) and end `to` apart.
// `dy`: the second finger's height above the first (so it can start off the graph).
async function pinch(page, x, y, gap, to, steps = 8, dy = 0) {
  const cdp = await page.context().newCDPSession(page);
  const at = (d) => [{ x: x - d / 2, y, id: 1 }, { x: x + d / 2, y: y - dy, id: 2 }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(gap) });
  for (let i = 1; i <= steps; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(gap + ((to - gap) * i) / steps) });
    await page.waitForTimeout(16);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

test("on a phone, pinching zooms the graph, not the page", async () => {
  const page = await h.open("/timeline/graph", { viewport: PHONE, touch: true });
  await page.getByRole("button", { name: /^Born, / }).waitFor({ timeout: 15_000 });
  const before = await ticks(page);
  const box = await page.locator('[aria-label^="Timeline graph"]').boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height - 60;
  await pinch(page, x, y, 60, 300);
  await page.waitForTimeout(200);
  const zoomed = await ticks(page);
  assert.notDeepEqual(zoomed, before, `spreading two fingers zooms in: ${before} → ${zoomed}`);
  assert.ok(zoomed.length === 0 || Number(zoomed[0]) > Number(before[0]), `zoomed in, so the first year shown is later: ${before} → ${zoomed}`);
  assert.equal(await page.evaluate(() => window.visualViewport?.scale ?? 1), 1, "the page itself did not zoom");
  // Pinching back out goes the other way.
  await pinch(page, x, y, 300, 60);
  await page.waitForTimeout(200);
  const out = await ticks(page);
  assert.ok(Number(out[0]) < Number(zoomed[0] ?? 9999), `pinching in zooms out: ${zoomed} → ${out}`);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a pinch with one finger off the graph still zooms the graph, not the page", async () => {
  const page = await h.open("/timeline/graph", { viewport: PHONE, touch: true });
  await page.getByRole("button", { name: /^Born, / }).waitFor({ timeout: 15_000 });
  const before = await ticks(page);
  const box = await page.locator('[aria-label^="Timeline graph"]').boundingBox();
  // The first finger just above the graph, on the strip under the buttons (not on one); the second on the graph's top edge.
  await pinch(page, box.x + box.width * 0.7, box.y - 3, 60, 220, 8, -50);
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.visualViewport?.scale ?? 1), 1, "the page itself did not zoom");
  assert.notDeepEqual(await ticks(page), before, "the graph zoomed");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a drag slides the drawing at once and draws again only when it is let go", async () => {
  const page = await h.open("/timeline/graph");
  await page.getByRole("button", { name: /^Born, / }).waitFor({ timeout: 15_000 });
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  const graph = page.locator('[aria-label^="Timeline graph"]');
  const box = await graph.boundingBox();
  await page.waitForTimeout(600); // the events of the new window come in, and are drawn
  // where a year's label is on screen, and how often the drawing's own parts are touched
  const year = async () => { const l = graph.getByText("2010", { exact: true }); return (await l.boundingBox()).x; };
  await page.evaluate(() => { window.__drawn = 0; new MutationObserver((ms) => { window.__drawn += ms.length; }).observe(document.querySelector('[aria-label^="Timeline graph"] svg'), { subtree: true, childList: true, attributes: true }); });
  const x0 = await year();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 40);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 100, box.y + box.height - 40, { steps: 10 });
  const x1 = await year();
  assert.ok(Math.abs(x1 - x0 - 100) <= 12, `the year follows the pointer: ${x0} → ${x1}`);
  assert.equal(await page.evaluate(() => window.__drawn), 0, "nothing is drawn again on the way");
  await page.waitForTimeout(150); // held still, so it does not glide on
  await page.mouse.up();
  await page.waitForFunction(() => window.__drawn > 0);
  assert.ok(Math.abs((await year()) - x1) < 2, "and nothing jumps when it is");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a pinch moves words and cards apart without stretching them", async () => {
  const page = await h.open("/timeline/graph", { viewport: PHONE, touch: true });
  const card = page.getByRole("button", { name: /^Born, / });
  await card.waitFor({ timeout: 15_000 });
  await page.waitForTimeout(600);
  const graph = page.locator('[aria-label^="Timeline graph"]');
  const box = await graph.boundingBox();
  const year = (y) => graph.getByText(y, { exact: true }).boundingBox();
  const before = { a: await year("2000"), b: await year("2010"), card: await card.boundingBox() };
  // two fingers spread a little, and stay down: the drawing is only slid and stretched, not made again
  const cdp = await page.context().newCDPSession(page);
  const x = box.x + box.width / 2, y = box.y + box.height - 60;
  const at = (d) => [{ x: x - d / 2, y, id: 1 }, { x: x + d / 2, y, id: 2 }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(100) });
  for (const d of [104, 108, 112, 116, 120, 125]) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(d) });
  await page.waitForTimeout(50);
  const during = { a: await year("2000"), b: await year("2010"), card: await card.boundingBox() };
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  assert.ok(during.b.x - during.a.x > (before.b.x - before.a.x) * 1.1, `the years move apart: ${before.b.x - before.a.x} → ${during.b.x - during.a.x}`);
  assert.ok(Math.abs(during.a.width - before.a.width) < 0.5, `a year keeps its width: ${before.a.width} → ${during.a.width}`);
  assert.ok(Math.abs(during.card.width - before.card.width) < 0.5, `so does a card: ${before.card.width} → ${during.card.width}`);
  assert.deepEqual(page.errors, []);
  await page.close();
});

// One finger, `dx` pixels in `steps` moves of about 16 ms, held still for `hold` ms before it lifts.
async function swipe(page, cdp, x, y, dx, { steps = 8, hold = 0 } = {}) {
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (dx * i) / steps, y, id: 1 }] });
    await page.waitForTimeout(16);
  }
  if (hold) await page.waitForTimeout(hold);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}
/** How far the graph has slid, in pixels, whichever drawing is on it: the place on screen of the moment a year's label marks. */
const yearAt = (page, year) => page.locator('[aria-label^="Timeline graph"]').getByText(year, { exact: true }).evaluate((e) => e.getBoundingClientRect().x);

test("a swipe glides on and slows to a stop; a finger held still first does not throw it", async () => {
  const page = await h.open("/timeline/graph", { viewport: PHONE, touch: true });
  await page.getByRole("button", { name: /^Born, / }).waitFor({ timeout: 15_000 });
  await page.waitForTimeout(600);
  const cdp = await page.context().newCDPSession(page);
  const box = await page.locator('[aria-label^="Timeline graph"]').boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height - 60;
  const x0 = await yearAt(page, "2010");
  await swipe(page, cdp, x, y, -60, { hold: 150 });
  const held = await yearAt(page, "2010");
  await page.waitForTimeout(300);
  assert.ok(Math.abs((await yearAt(page, "2010")) - held) < 2, "held still, it stays where it was let go");
  assert.ok(held < x0 - 20 && held > x0 - 62, `and went no further than the finger: ${x0} → ${held}`);
  await swipe(page, cdp, x, y, 60);
  const at = [];
  for (let i = 0; i < 4; i++) { at.push(await yearAt(page, "2010")); await page.waitForTimeout(350); }
  const steps = at.slice(1).map((v, i) => v - at[i]);
  assert.ok(steps[0] > 10, `it goes on after the finger lifts: ${at}`);
  assert.ok(steps[0] > steps[1] && steps[1] >= steps[2], `slower and slower: ${steps}`);
  await page.waitForTimeout(2500);
  const end = await yearAt(page, "2010");
  await page.waitForTimeout(300);
  assert.ok(Math.abs((await yearAt(page, "2010")) - end) < 1, "and comes to rest");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a tap on a gliding graph stops it and opens nothing", async () => {
  const page = await h.open("/timeline/graph", { viewport: PHONE, touch: true });
  await page.getByRole("button", { name: /^Born, / }).waitFor({ timeout: 15_000 });
  await page.waitForTimeout(600);
  const cdp = await page.context().newCDPSession(page);
  const box = await page.locator('[aria-label^="Timeline graph"]').boundingBox();
  const url = page.url();
  await swipe(page, cdp, box.x + box.width / 2, box.y + box.height - 60, 60);
  await page.waitForTimeout(150);
  // on a card, wherever one is by now
  const card = await page.evaluate(() => {
    const g = document.querySelector('[aria-label^="Timeline graph"]'), r = g.getBoundingClientRect();
    for (const b of g.querySelectorAll('[role="button"], button')) {
      const c = b.getBoundingClientRect(), x = c.x + c.width / 2, y = c.y + c.height / 2;
      if (x > r.x + 60 && x < r.right - 60 && y > r.y && y < r.bottom && b.contains(document.elementFromPoint(x, y))) return { x, y };
    }
  });
  assert.ok(card, "a card to put the finger on");
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...card, id: 1 }] });
  const caught = await yearAt(page, "2010");
  await page.waitForTimeout(100);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(500);
  assert.equal(page.url(), url, "the card did not open");
  assert.ok(Math.abs((await yearAt(page, "2010")) - caught) < 2, "and it stopped under the finger");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a hard swipe never runs off what is drawn, or stops short, however slowly it is drawn", async () => {
  const loads = (page) => page.evaluate(() => window.__mock.calls.slice(window.loadsBefore).filter(([name]) => name.startsWith("range")).length);
  // several at once: what went wrong took a few tries to show
  const went = await Promise.all([1, -1, 1, -1].map(async (dir) => {
    const page = await h.open("/timeline/graph", { viewport: PHONE, touch: true, mock: { faults: { range: { ms: 250 } } } });
    await page.getByRole("button", { name: /^Born, / }).waitFor({ timeout: 15_000 });
    for (let i = 0; i < 5; i++) await page.locator('[aria-label^="Timeline graph"]').press("+");
    await page.waitForTimeout(1000);
    const box = await page.locator('[aria-label^="Timeline graph"]').boundingBox();
    // Every redraw takes 80 ms, as on a phone. At each frame: how far it has slid, and how much of the graph has no drawing under it.
    await page.evaluate(() => {
      const g = document.querySelector('[aria-label^="Timeline graph"]'), svg = g.querySelector("svg"), box = g.getBoundingClientRect();
      const slider = svg.parentElement.parentElement.parentElement, at = () => new DOMMatrix(getComputedStyle(slider).transform).e;
      const set = Element.prototype.setAttribute;
      let last = 0, was = at();
      Element.prototype.setAttribute = function (...a) {
        if (svg.contains(this) && performance.now() - last > 30) { const t = performance.now(); while (performance.now() - t < 80); last = performance.now(); }
        return set.apply(this, a);
      };
      Object.assign(window, { slid: 0, bare: 0, loadsBefore: window.__mock.calls.length });
      const frame = () => {
        const now = at(), r = svg.getBoundingClientRect();
        window.slid += now - was; was = now;
        window.bare = Math.max(window.bare, r.left - box.left, box.right - r.right);
        requestAnimationFrame(frame);
      };
      frame();
    });
    const cdp = await page.context().newCDPSession(page);
    // 330 pixels in 30 ms by the events' own clock, so that a busy machine does not make it a slower swipe
    const x = dir > 0 ? box.x + 20 : box.x + box.width - 20, y = box.y + box.height - 60, t0 = Date.now() / 1000;
    const touch = (type, i) => cdp.send("Input.dispatchTouchEvent", { type, timestamp: t0 + i * 0.01, touchPoints: type === "touchEnd" ? [] : [{ x: x + dir * 110 * i, y, id: 1 }] });
    await touch("touchStart", 0);
    for (const i of [1, 2, 3]) { await touch("touchMove", i); await page.waitForTimeout(16); }
    await touch("touchEnd", 3.5);
    await page.waitForTimeout(100);
    const early = await loads(page);
    await page.waitForTimeout(3500);
    const r = { early, loads: await loads(page), ...await page.evaluate(() => ({ slid: Math.round(Math.abs(window.slid)), bare: Math.round(window.bare) })) };
    assert.deepEqual(page.errors, []);
    await page.close();
    return r;
  }));
  for (const r of went) {
    assert.ok(r.bare < 2, `always drawn: ${JSON.stringify(went)}`);
    // a phone has what is around it loaded further out; after the swipe it asks once more, for what is around where it ended
    assert.ok(r.early <= 1 && r.loads <= 2, `all it passes is loaded at most once, as it sets off: ${JSON.stringify(went)}`);
    assert.ok(r.slid > 1000, `and it goes all the way: ${JSON.stringify(went)}`);
  }
});
