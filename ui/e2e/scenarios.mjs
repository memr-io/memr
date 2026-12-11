// Browser scenarios any backend driver can run: the real app, signed in, against a real service and database. A driver says how to
// reach its backend; the scenarios say what a person does and what must be true afterwards, the same for every backend.
//
// A driver is an object with:
//   name             shown in each test's name
//   offers           a Set of the optional features this backend's app turns on: "undo" (Undo in Recent changes), "pictures"
//                    (entry pictures), "timeline-mode" (the header's Timeline opens the graph), "builtin-lane-delete" (built-in
//                    lanes can be deleted once empty), "usage" (the usage report; needs `tool`). A scenario that needs one the driver lacks is skipped, and says so.
//   api(method, path, body?)   call the service's /api/<path> as the signed-in person; resolves to the parsed JSON, throws on an error status
//   tool(name, args, session)  (for "usage") call an MCP tool as the person, with that session id; resolves to its parsed answer
//   open(device, { query?, hash? })   a new page of the app, signed in, at /?<query>#<hash>; `page.errors` collects page errors
//   close()          (optional) close what open() made since the last call; runScenarios calls it after each test
//
// runScenarios(test, hooks, async () => driver) registers every scenario with node:test. The data each scenario reads is added through
// the driver's api, with names prefixed "E2E <random>" (the database is expected to be a throwaway).
import assert from "node:assert/strict";
import { DESKTOP, PHONE } from "./helpers.mjs";

/** A 2x2 PNG: small enough to need no shrinking, real enough for the browser to decode. */
export const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==", "base64");

const text = (page, sel) => page.evaluate((s) => document.querySelector(s)?.innerText ?? "", sel);

/** What every scenario starts from: a project with a to-do in it, a loose to-do and two events. */
async function seed(d, tag) {
  const project = await d.api("POST", "entities", { kind: "project", name: `${tag} Garden` });
  await d.api("POST", "entities", { kind: "todo", name: `${tag} Dig the bed`, parent_id: project.id });
  await d.api("POST", "entities", { kind: "todo", name: `${tag} Loose to-do` });
  const born = await d.api("POST", "events", { title: `${tag} Born`, start: "1990-05-04", lane: "life", importance: 9, source: "from-test" });
  const job = await d.api("POST", "events", { title: `${tag} Started a job`, start: "2018-03", lane: "career", importance: 8, source: "from-test" });
  return { project: project.id, born: born.id, job: job.id };
}

/** The scenarios: { name, needs?: feature, device?, run(d, ctx) } where ctx is { tag, ids }. */
export const scenarios = [
  {
    name: "the to-do list shows what the API holds",
    async run(d, { tag }) {
      const page = await d.open(DESKTOP);
      await page.getByText(`${tag} Loose to-do`).waitFor({ timeout: 8000 });
      await page.getByText(`${tag} Dig the bed`).waitFor({ timeout: 2000 });
      assert.deepEqual(page.errors, []);
    },
  },
  {
    name: "a project opens as a page with the to-do nested under it",
    async run(d, { tag }) {
      const page = await d.open(DESKTOP);
      await page.locator("#pages-nav [data-place=pages]").click();
      await page.locator("#tasks").getByText(`${tag} Garden`).first().click();
      await page.locator("#tasks").getByText(`${tag} Dig the bed`).waitFor({ timeout: 8000 });
      assert.match(await text(page, "#tasks"), new RegExp(`Pages[\\s\\S]*${tag} Garden`));
      assert.deepEqual(page.errors, []);
    },
  },
  {
    name: "adding a to-do in the page reaches the database",
    async run(d, { tag }) {
      const page = await d.open(DESKTOP);
      await page.locator("#tasks input[placeholder^='Add a to-do']").waitFor({ timeout: 8000 });
      await page.locator("#tasks input[placeholder^='Add a to-do']").fill(`${tag} Typed in`);
      await page.locator("#tasks button", { hasText: /^Add$/ }).first().click();
      await page.getByText(`${tag} Typed in`).waitFor({ timeout: 8000 });
      const found = await d.api("GET", "notes?kind=todo");
      assert.ok(found.some((n) => n.name === `${tag} Typed in`));
    },
  },
  {
    name: "any name can be an assignee, and it becomes a filter chip (none is built in)",
    async run(d, { tag }) {
      const page = await d.open(DESKTOP);
      await page.locator("#tasks input[placeholder^='Add a to-do']").waitFor({ timeout: 8000 });
      assert.equal(await page.locator("#tasks [data-todo-who='kyle']").count(), 0, "a name was built in");
      await page.locator("#tasks input[placeholder^='Add a to-do']").fill(`${tag} For Pat`);
      await page.locator("#tasks input[name=assignee]").fill("pat");
      await page.locator("#tasks button", { hasText: /^Add$/ }).first().click();
      await page.locator("#tasks [data-todo-who='pat']").waitFor({ timeout: 8000 });
      const found = await d.api("GET", "notes?kind=todo");
      assert.equal(found.find((n) => n.name === `${tag} For Pat`)?.assignee, "pat");
    },
  },
  {
    name: "a claimed to-do shows who holds it, a stale claim says so, and Release hands it back",
    async run(d, { tag }) {
      const live = await d.api("POST", "entities", { kind: "todo", name: `${tag} Live claim` });
      const dead = await d.api("POST", "entities", { kind: "todo", name: `${tag} Dead claim` });
      const ago = (h) => new Date(Date.now() - h * 3600000).toISOString().replace(/\.\d+Z$/, "Z");
      await d.api("PATCH", `entities/${live.id}`, { meta: { status: "in_progress", claimed_by: "claude-1", claimed_at: ago(1) } });
      await d.api("PATCH", `entities/${dead.id}`, { meta: { status: "in_progress", claimed_by: "claude-2", claimed_at: ago(9) } });
      const found = await d.api("GET", "notes?kind=todo&status=in_progress");
      assert.equal(found.find((n) => n.id === live.id)?.claimed?.stale, false);
      assert.equal(found.find((n) => n.id === dead.id)?.claimed?.stale, true, "9 hours without a renewal is stale");
      const page = await d.open(DESKTOP);
      page.on("dialog", (dlg) => void dlg.accept());
      await page.locator("#tasks").getByText(`${tag} Live claim`).waitFor({ timeout: 8000 });
      const group = await text(page, "#tasks");
      assert.match(group, /in progress/i);
      assert.match(group, /claude-1/);
      assert.match(group, /claude-2/);
      assert.match(group, /probably stopped/, "the dead claim is flagged");
      await page.locator(`#tasks [data-release="${dead.id}"]`).click();
      await page.locator(`#tasks [data-release="${dead.id}"]`).waitFor({ state: "detached", timeout: 8000 });
      const after = await d.api("GET", "notes?kind=todo");
      const back = after.find((n) => n.id === dead.id);
      assert.equal(back.status, "open");
      assert.equal(back.meta.claimed_by, undefined, "the claim went with the release");
      assert.equal(after.find((n) => n.id === live.id)?.status, "in_progress", "the live one was not touched");
      assert.deepEqual(page.errors, []);
    },
  },
  {
    name: "Claim in a to-do's panel takes it atomically; a second claimer is told who holds it",
    async run(d, { tag }) {
      const todo = await d.api("POST", "entities", { kind: "todo", name: `${tag} To claim` });
      const page = await d.open(DESKTOP);
      await page.locator("#tasks").getByText(`${tag} To claim`).first().click();
      await page.locator(`[data-claim="${todo.id}"]`).click();
      await page.locator(`[data-release="${todo.id}"]`).first().waitFor({ timeout: 8000 });
      const mine = (await d.api("GET", "notes?kind=todo&status=in_progress")).find((n) => n.id === todo.id);
      assert.equal(mine?.status, "in_progress");
      assert.ok(mine?.claimed?.by, "the claim names who holds it");
      const second = await d.api("POST", `entities/${todo.id}/claim`, { by: "claude-9" });
      assert.equal(second.claimed, false);
      assert.equal(second.reason, "in_progress");
      assert.equal(second.held_by, mine.claimed.by);
      assert.deepEqual(page.errors, []);
    },
  },
  ...[DESKTOP, PHONE].map((device) => ({
    name: `${device.name} · the Timeline opens the graph, starts at the first event and Tasks leads back`,
    needs: device.phone ? undefined : "timeline-mode",
    async run(d, { tag }) {
      const page = await d.open(device);
      await page.locator("#tasks").getByText(`${tag} Loose to-do`).waitFor({ timeout: 8000 });
      if (device.phone) {
        await page.locator(".tabbar [data-tab=feed]").click();
        await page.locator("[data-tl-view=graph]").click();
      } else await page.locator("[data-switch-view=list]").click();
      await page.locator("#timeline svg").first().waitFor({ timeout: 8000 });
      await page.waitForFunction(() => /19\d\d|20\d\d/.test(document.getElementById("timeline")?.innerText ?? ""), null, { timeout: 8000 });
      const axis = await text(page, "#timeline");
      assert.ok(!/\b1900\b/.test(axis), `the window still starts at the 1900 placeholder: ${axis.slice(0, 200)}`);
      if (device.phone) await page.locator(".tabbar [data-tab=todos]").click();
      else await page.locator("[data-switch-view=tasks]").click();
      await page.locator("#tasks").getByText(`${tag} Loose to-do`).waitFor({ timeout: 8000 });
      assert.deepEqual(page.errors, []);
    },
  })),
  {
    name: "Settings: a lane is added and deleted",
    async run(d, { tag }) {
      const page = await d.open(DESKTOP);
      await page.locator("#open-settings").click();
      await page.locator(".settings-tabs [data-tab=lanes]").click();
      const lane = `Lane ${tag.slice(4)}`;
      await page.locator(".lane-add-label").fill(lane);
      await page.locator("form.lane-add button[type=submit]").click();
      const row = page.locator(".lane-row", { has: page.locator(`input.lane-label[value="${lane}"]`) });
      await row.waitFor({ timeout: 8000 });
      assert.ok((await d.api("GET", "lanes")).some((l) => l.label === lane), "the lane reached the service");
      page.once("dialog", (dlg) => dlg.accept());
      await row.locator("[data-act=delete]").click();
      await row.waitFor({ state: "detached", timeout: 8000 });
      assert.ok(!(await d.api("GET", "lanes")).some((l) => l.label === lane), "and is gone from it");
      assert.deepEqual(page.errors, []);
    },
  },
  {
    name: "a built-in lane with events cannot be deleted, and the server's reason is shown",
    needs: "builtin-lane-delete",
    async run(d) {
      const page = await d.open(DESKTOP);
      await page.locator("#open-settings").click();
      await page.locator(".settings-tabs [data-tab=lanes]").click();
      const row = page.locator(".lane-row", { has: page.locator("input.lane-label[value='Life']") });
      await row.waitFor({ timeout: 8000 });
      page.once("dialog", (dlg) => dlg.accept());
      await row.locator("[data-act=delete]").click();
      await page.locator(".lanes-error").getByText(/still has events/).waitFor({ timeout: 8000 });
    },
  },
  {
    name: "a page that is renamed has a new address, and the old one still opens it",
    async run(d, { tag }) {
      const old = (await d.api("POST", "entities", { kind: "project", name: `${tag} Shed` })).id;
      await d.api("POST", "entities", { kind: "todo", name: `${tag} Sweep up`, parent_id: old });
      const hashOf = (id) => `entity=${encodeURIComponent(id)}`;
      const page = await d.open(DESKTOP, { hash: hashOf(old) });
      const tasks = page.locator("#tasks");
      await tasks.getByText(`${tag} Sweep up`).first().waitFor({ timeout: 8000 });
      await tasks.locator(".page-menu summary").click();
      await tasks.locator(`.page-menu [data-edit-entity="${old}"]`).click();
      const form = page.locator("form#editor");
      await form.locator("input[name=name]").fill(`${tag} Workshop`);
      await form.locator("button[type=submit]").click();
      const now = old.replace(/shed$/, "workshop");
      await page.waitForFunction((h) => location.hash === `#${h}`, hashOf(now), { timeout: 8000 });
      await tasks.getByText(`${tag} Workshop`).first().waitFor({ timeout: 8000 });
      await tasks.getByText(`${tag} Sweep up`).first().waitFor({ timeout: 8000 });
      assert.equal((await d.api("GET", `entities/${encodeURIComponent(old)}`)).id, now);
      const again = await d.open(DESKTOP, { hash: hashOf(old) });
      await again.locator("#tasks").getByText(`${tag} Sweep up`).first().waitFor({ timeout: 8000 });
      await again.waitForFunction((h) => location.hash === `#${h}`, hashOf(now), { timeout: 8000 });
      assert.deepEqual([...page.errors, ...again.errors], []);
    },
  },
  {
    name: "an event is edited in its panel, and the change is kept",
    async run(d, { tag, ids }) {
      const page = await d.open(DESKTOP, { hash: `event=${encodeURIComponent(ids.job)}` });
      const panel = page.locator("#panel-body");
      await panel.locator("h2", { hasText: `${tag} Started a job` }).waitFor({ timeout: 8000 });
      await panel.locator(`[data-edit="${ids.job}"]`).click();
      const form = page.locator("form#editor");
      await form.locator("input[name=title]").fill(`${tag} Started a new job`);
      await form.locator("textarea[name=summary]").fill("Moved to a team that builds things.");
      await form.locator("button[type=submit]").click();
      await panel.locator("h2", { hasText: `${tag} Started a new job` }).waitFor({ timeout: 8000 });
      await panel.getByText("Moved to a team that builds things.").waitFor({ timeout: 4000 });
      const kept = await d.api("GET", `events/${encodeURIComponent(ids.job)}`);
      assert.equal(kept.title, `${tag} Started a new job`);
      assert.equal(kept.summary, "Moved to a team that builds things.");
      assert.equal(kept.lane, "career", "what was not touched stays");
      assert.equal(kept.start, "2018-03");
      await page.reload();
      await panel.locator("h2", { hasText: `${tag} Started a new job` }).waitFor({ timeout: 8000 });
      assert.deepEqual(page.errors, []);
    },
  },
  {
    name: "search suggests while typing, opens what is picked, and lists every match on Enter",
    async run(d, { tag }) {
      const word = `Zq${tag.slice(4)}`;
      await d.api("POST", "events", { title: `${tag} Climbed ${word} hill`, start: "2015-07-02", lane: "travel", importance: 5, source: "from-test" });
      await d.api("POST", "entities", { kind: "place", name: `${tag} ${word} hut` });
      const page = await d.open(DESKTOP);
      await page.locator("#tasks").getByText(`${tag} Loose to-do`).waitFor({ timeout: 8000 });
      await page.locator("#q").fill(word);
      const box = page.locator("#search-suggest");
      await box.getByText(`${tag} Climbed ${word} hill`).waitFor({ timeout: 8000 });
      await box.getByText(`${tag} ${word} hut`).waitFor({ timeout: 4000 });
      await box.getByText(`${tag} Climbed ${word} hill`).click();
      await page.locator("#panel-body h2", { hasText: `${tag} Climbed ${word} hill` }).waitFor({ timeout: 8000 });
      await page.locator("#q").fill(word);
      await box.getByText(`${tag} ${word} hut`).waitFor({ timeout: 8000 });
      await page.locator("#q").press("Enter");
      const panel = page.locator("#panel-body");
      await panel.getByText(`Results for “${word}”`).waitFor({ timeout: 8000 });
      await panel.getByText(`${tag} Climbed ${word} hill`).waitFor({ timeout: 4000 });
      await panel.getByText(`${tag} ${word} hut`).waitFor({ timeout: 4000 });
      // (search is also by meaning where the backend can, so other entries may be listed with these, in any order: no more is asserted)
      assert.deepEqual(page.errors, []);
    },
  },
  {
    name: "Recent changes lists an edit, and Undo (where offered) puts it back",
    async run(d, { tag }) {
      const e = await d.api("POST", "events", { title: `${tag} Moved house`, start: "2012", lane: "life", importance: 6, source: "from-test" });
      await d.api("PATCH", `events/${encodeURIComponent(e.id)}`, { title: `${tag} Moved to the coast` });
      const page = await d.open(DESKTOP);
      await page.locator("#tasks").getByText(`${tag} Loose to-do`).waitFor({ timeout: 8000 });
      await page.locator("#show-changes").click();
      const panel = page.locator("#panel-body");
      const card = panel.locator("li.card", { hasText: `${tag} Moved to the coast` }).first();
      await card.waitFor({ timeout: 8000 });
      assert.match(await card.innerText(), /Edited/);
      if (!d.offers.has("undo")) {
        assert.equal(await panel.locator("[data-undo]:visible").count(), 0, "no Undo where it is not offered");
        assert.deepEqual(page.errors, []);
        return;
      }
      await card.locator("[data-undo]").click();
      await panel.locator("li.card.reverted", { hasText: `${tag} Moved to the coast` }).first().waitFor({ timeout: 8000 });
      assert.equal((await d.api("GET", `events/${encodeURIComponent(e.id)}`)).title, `${tag} Moved house`, "the title is back");
      // the undo is itself a change, listed first
      const first = await panel.locator("li.card").first().innerText();
      assert.match(first, /reverts change \d+/);
      assert.match(first, new RegExp(`${tag} Moved house`));
      assert.deepEqual(page.errors, []);
    },
  },
  {
    name: "Settings · Usage: the calls an assistant made show up by note name, as text",
    needs: "usage",
    async run(d, { tag }) {
      const session = `e2e-${tag.slice(4)}`;
      await d.tool("search", { query: `${tag} nothing-matches-this-zzz` }, session);
      const found = await d.tool("search", { query: `${tag} Garden` }, session);
      const garden = found.results.find((x) => x.name === `${tag} Garden`);
      assert.ok(garden, "the project is found");
      await d.tool("get", { id: garden.id }, session);
      const page = await d.open(DESKTOP);
      await page.locator("#open-settings").click();
      await page.locator(".settings-tabs [data-tab=usage]").click();
      const pane = page.locator("#settings-dialog");
      await pane.getByText("tool calls in", { exact: false }).waitFor({ timeout: 8000 });
      await pane.locator(".usage-table td", { hasText: `${tag} Garden` }).first().waitFor({ timeout: 4000 });
      assert.match(await pane.innerText(), /searches found nothing/);
      assert.ok((await pane.innerText()).includes(session), "the visit is named by the client's session id");
      assert.deepEqual(page.errors, []);
    },
  },
  {
    name: "a picture is added to an event, shown, and removed",
    needs: "pictures",
    async run(d, { tag, ids }, { file }) {
      const page = await d.open(DESKTOP, { hash: `event=${encodeURIComponent(ids.born)}` });
      const panel = page.locator("#panel-body");
      await panel.locator("h2", { hasText: `${tag} Born` }).waitFor({ timeout: 8000 });
      await panel.locator(`[data-picture-input="${ids.born}"]`).setInputFiles(file);
      const img = panel.locator("figure.entry-picture img:not([hidden])"); // a redraw starts over with a hidden one
      await img.waitFor({ state: "visible", timeout: 8000 });
      // visible is not loaded: wait for the image to decode before reading its size
      assert.ok(await img.evaluate((i) => i.decode().then(() => i.naturalWidth > 0, () => false)), "the picture loads");
      await panel.locator(`[data-picture-remove="${ids.born}"]`).waitFor({ timeout: 4000 });
      await page.reload();
      await img.waitFor({ state: "visible", timeout: 8000 });
      await panel.locator(`[data-picture-remove="${ids.born}"]`).click();
      await panel.locator("figure.entry-picture").waitFor({ state: "detached", timeout: 8000 });
      await page.reload();
      await panel.locator(`[data-picture-pick="${ids.born}"]`).waitFor({ timeout: 8000 });
      assert.equal(await panel.locator("figure.entry-picture").count(), 0, "it stays removed");
      assert.deepEqual(page.errors, []);
    },
  },
];

/**
 * Register every scenario as a node:test test. `hooks` is node:test's { before, afterEach }; `driver()` resolves to the driver
 * once it is ready (node:test may run several `before` hooks at once, so the caller's setup cannot be assumed done when this
 * module's hook runs: the driver promise waits for it). `skip` (a reason) skips them all; `prefix`
 * starts each test's name. Returns { tag, ids }: the tag the seeded names start with (known at once) and their ids (after `before`).
 */
export function runScenarios(test, { before, afterEach }, driver, { skip = false, prefix = "" } = {}) {
  const tag = `E2E ${Math.random().toString(36).slice(2, 7)}`;
  const ctx = { tag, ids: null };
  const scratch = {};
  let d = null;
  before(async () => {
    if (skip) return;
    d = await driver();
    ctx.ids = await seed(d, tag);
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    scratch.file = join(mkdtempSync(join(tmpdir(), "memr-scenario-")), "picture.png");
    writeFileSync(scratch.file, TINY_PNG);
  });
  afterEach(async () => { await d?.close?.(); });
  for (const s of scenarios) {
    test(`${prefix}${s.name}`, { skip }, async (t) => {
      if (s.needs && !d.offers.has(s.needs)) { t.skip(`${d.name} does not offer ${s.needs}`); return; }
      await s.run(d, ctx, scratch);
    });
  }
  return ctx;
}
