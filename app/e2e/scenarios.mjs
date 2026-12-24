// Browser scenarios any backend driver can run against the app: signed in, against a real service and database. A driver says how
// to reach its backend; the scenarios say what a person does and what must be true afterwards, the same for every backend (memrd
// in memrd.test.mjs, memr.io's service in the private repo).
//
// A driver is an object with:
//   name             shown in each test's name
//   offers           a Set of the optional features this backend turns on: "undo" (Undo in Recent changes), "pictures" (entry
//                    pictures), "builtin-lane-delete" (built-in lanes can be deleted once empty), "usage" (the usage report; needs
//                    `tool`). A scenario that needs one the driver lacks is skipped, and says so.
//   api(method, path, body?)   call the service's /api/<path> as the signed-in person; resolves to the parsed JSON, throws on an error status
//   tool(name, args, session)  (for "usage") call an MCP tool as the person, with that session id; resolves to its parsed answer
//   open(device, path?)        a new page of the app, signed in, at `path` (default /todos); `page.errors` collects page errors
//   close()          (optional) close what open() made since the last call; runScenarios calls it after each test
//
// runScenarios(test, hooks, async () => driver) registers every scenario with node:test. The data each scenario reads is added through
// the driver's api, with names prefixed "E2E <random>" (the database is expected to be a throwaway).
import assert from "node:assert/strict";

export const PHONE = { name: "phone", viewport: { width: 390, height: 800 }, phone: true };
export const DESKTOP = { name: "desktop", viewport: { width: 1280, height: 800 }, phone: false };

/** A 2x2 PNG: small enough to need no shrinking, real enough for the browser to decode. */
export const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==", "base64");

const T = { timeout: 15_000 };
const at = (kind, id) => `/${kind}/${encodeURIComponent(id)}`;
const settingsTab = (page, name) => page.getByRole("group", { name: "Settings" }).getByRole("button", { name, exact: true }).click(T);

/** What every scenario starts from: a project with a to-do in it, a loose to-do and two events. */
async function seed(d, tag) {
  const project = await d.api("POST", "entities", { kind: "project", name: `${tag} Garden` });
  await d.api("POST", "entities", { kind: "todo", name: `${tag} Dig the bed`, parent_id: project.id });
  await d.api("POST", "entities", { kind: "todo", name: `${tag} Loose to-do` });
  const born = await d.api("POST", "events", { title: `${tag} Born`, start: "1990-05-04", lane: "life", importance: 9, source: "from-test" });
  const job = await d.api("POST", "events", { title: `${tag} Started a job`, start: "2018-03", lane: "career", importance: 8, source: "from-test" });
  return { project: project.id, born: born.id, job: job.id };
}

export const scenarios = [
  {
    name: "the to-do list shows what the API holds",
    async run(d, { tag }) {
      const page = await d.open(DESKTOP);
      await page.getByRole("link", { name: `${tag} Loose to-do` }).first().waitFor(T);
      await page.getByRole("link", { name: `${tag} Dig the bed` }).first().waitFor();
      assert.deepEqual(page.errors, []);
    },
  },
  {
    name: "a project opens as a page with the to-do nested under it",
    async run(d, { tag }) {
      const page = await d.open(DESKTOP, "/notes");
      await page.getByRole("link", { name: `${tag} Garden` }).first().click(T);
      await page.getByRole("heading", { name: `${tag} Garden`, level: 2 }).waitFor(T);
      await page.getByRole("link", { name: `${tag} Dig the bed` }).first().waitFor();
      assert.deepEqual(page.errors, []);
    },
  },
  {
    name: "a page's [[links]] open the pages they name, and the page named lists it under Mentioned in",
    async run(d, { tag }) {
      const plan = await d.api("POST", "entities", { kind: "project", name: `${tag} Plan`, detail: `Next: [[${tag} Garden]] and [[${tag} Nowhere]].` });
      const page = await d.open(DESKTOP, at("pages", plan.id));
      await page.getByLabel(`${tag} Nowhere (no entry with this name yet)`).waitFor(T);
      await page.locator("[dir=auto]", { hasText: /^Next: / }).getByRole("link", { name: `${tag} Garden` }).click(T);
      await page.getByRole("heading", { name: `${tag} Garden`, level: 2 }).waitFor(T);
      const mentioned = page.getByRole("heading", { name: /Mentioned in/i }).locator("..");
      await mentioned.getByRole("link", { name: `${tag} Plan` }).waitFor(T);
      assert.deepEqual(page.errors, []);
    },
  },
  {
    name: "adding a to-do reaches the database, with any name as its assignee (none is built in)",
    async run(d, { tag }) {
      const page = await d.open(DESKTOP);
      const add = page.getByRole("form", { name: "Add" });
      await add.getByLabel("Name", { exact: true }).fill(`${tag} For Pat`, T);
      await add.getByLabel("Who does it").fill("pat");
      await add.getByRole("button", { name: "Add", exact: true }).click();
      await page.getByRole("link", { name: `${tag} For Pat` }).first().waitFor(T);
      const found = await d.api("GET", "notes?kind=todo");
      assert.equal(found.find((n) => n.name === `${tag} For Pat`)?.assignee, "pat");
      assert.deepEqual(page.errors, []);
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
      const row = (name) => page.getByRole("listitem").filter({ has: page.getByRole("link", { name, exact: true }) });
      await row(`${tag} Live claim`).getByText(/claude-1/).waitFor(T);
      await row(`${tag} Dead claim`).getByText(/claude-2/).waitFor();
      await row(`${tag} Dead claim`).getByText(/probably stopped/).waitFor();
      assert.equal(await row(`${tag} Live claim`).getByText(/probably stopped/).count(), 0, "a live claim is not flagged");
      await row(`${tag} Dead claim`).getByRole("button", { name: "Release" }).click();
      await row(`${tag} Dead claim`).getByRole("button", { name: "Release" }).waitFor({ state: "detached", ...T });
      const after = await d.api("GET", "notes?kind=todo");
      const back = after.find((n) => n.id === dead.id);
      assert.equal(back.status, "open");
      assert.equal(back.meta.claimed_by, undefined, "the claim went with the release");
      assert.equal(after.find((n) => n.id === live.id)?.status, "in_progress", "the live one was not touched");
      assert.deepEqual(page.errors, []);
    },
  },
  {
    name: "Claim on a to-do's page takes it atomically; a second claimer is told who holds it",
    async run(d, { tag }) {
      const todo = await d.api("POST", "entities", { kind: "todo", name: `${tag} To claim` });
      const page = await d.open(DESKTOP, at("entry", todo.id));
      await page.getByRole("button", { name: "Claim", exact: true }).click(T);
      await page.getByRole("button", { name: "Release" }).first().waitFor(T);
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
    name: `${device.name} · the graph starts at the first event, not at a placeholder year, and To-dos leads back`,
    async run(d, { tag }) {
      const page = await d.open(device);
      await page.getByRole("link", { name: `${tag} Loose to-do` }).first().waitFor(T);
      const nav = page.getByTestId(device.phone ? "tabbar" : "sidebar");
      await nav.getByRole("tab", { name: /Timeline/ }).click();
      await page.getByRole("group", { name: "Timeline view" }).getByRole("button", { name: "Graph" }).click(T);
      // loaded once a card is drawn. Not this run's own "Born" card: the graph keeps only the cards that fit, and on a
      // database other tests have filled, another milestone near 1990 can take its place (CI saw that now and then)
      const graph = page.locator('[aria-label^="Timeline graph"]');
      await graph.waitFor(T);
      await page.getByRole("button", { name: /, .*\b\d{4}\b/ }).first().waitFor(T); // a card: "<title>, <dates>"
      // what is on screen: the graph is drawn a screen past each edge, and its labels out there are in the page too
      const axis = await graph.evaluate((g) => {
        const box = g.getBoundingClientRect();
        return [...g.querySelectorAll('div[dir="auto"]')].filter((l) => { const r = l.getBoundingClientRect(); return r.right > box.left && r.left < box.right; }).map((l) => l.textContent).join("\n");
      });
      assert.ok(/19\d\d|20\d\d/.test(axis), `no years on the axis: ${axis.slice(0, 200)}`);
      assert.ok(!/\b1900\b/.test(axis), `the window still starts at the 1900 placeholder: ${axis.slice(0, 200)}`);
      await nav.getByRole("tab", { name: /To-dos/ }).click();
      await page.getByRole("link", { name: `${tag} Loose to-do` }).first().waitFor(T);
      assert.deepEqual(page.errors, []);
    },
  })),
  {
    name: "Settings: a lane is added and deleted",
    async run(d, { tag }) {
      const page = await d.open(DESKTOP, "/settings");
      const lane = `Lane ${tag.slice(4)}`;
      const list = page.getByRole("list", { name: "Lanes" });
      await list.getByRole("listitem").first().waitFor(T);
      await page.getByLabel("Name of the new lane").fill(lane);
      await page.getByRole("button", { name: "Add lane" }).click();
      await list.getByRole("listitem", { name: lane }).waitFor(T);
      assert.ok((await d.api("GET", "lanes")).some((l) => l.label === lane), "the lane reached the service");
      page.once("dialog", (dlg) => dlg.accept());
      await list.getByRole("listitem", { name: lane }).getByRole("button", { name: "Delete" }).click();
      await list.getByRole("listitem", { name: lane }).waitFor({ state: "detached", ...T });
      assert.ok(!(await d.api("GET", "lanes")).some((l) => l.label === lane), "and is gone from it");
      assert.deepEqual(page.errors, []);
    },
  },
  {
    name: "a built-in lane with events cannot be deleted, and the server's reason is shown",
    needs: "builtin-lane-delete",
    async run(d) {
      const page = await d.open(DESKTOP, "/settings");
      const life = page.getByRole("list", { name: "Lanes" }).getByRole("listitem", { name: "Life" });
      page.once("dialog", (dlg) => dlg.accept());
      await life.getByRole("button", { name: "Delete" }).click(T);
      await page.getByRole("alert").getByText(/still has events/).waitFor(T);
      // (the refusal itself is logged by the browser as a failed request: that is the point here, so page.errors is not checked)
    },
  },
  {
    name: "a page that is renamed has a new address, and the old one still opens it",
    async run(d, { tag }) {
      const old = (await d.api("POST", "entities", { kind: "project", name: `${tag} Shed` })).id;
      await d.api("POST", "entities", { kind: "todo", name: `${tag} Sweep up`, parent_id: old });
      const page = await d.open(DESKTOP, at("pages", old));
      await page.getByRole("link", { name: `${tag} Sweep up` }).first().waitFor(T);
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      // visible, and any of them: the page's own add box (also "Name") stays mounted, hidden, under the editor
      const name = page.getByLabel("Name", { exact: true }).filter({ visible: true });
      await page.waitForFunction(() => [...document.querySelectorAll('input[aria-label="Name"]')].some((i) => i.value));
      await name.fill(`${tag} Workshop`);
      await page.getByRole("button", { name: "Save" }).click();
      const now = old.replace(/shed$/, "workshop");
      await page.getByRole("heading", { name: `${tag} Workshop`, level: 2 }).waitFor(T);
      await page.waitForFunction((id) => decodeURIComponent(location.pathname).endsWith(id), now, T);
      assert.equal((await d.api("GET", `entities/${encodeURIComponent(old)}`)).id, now);
      const again = await d.open(DESKTOP, at("pages", old));
      await again.getByRole("link", { name: `${tag} Sweep up` }).first().waitFor(T);
      await again.waitForFunction((id) => decodeURIComponent(location.pathname).endsWith(id), now, T);
      assert.deepEqual([...page.errors, ...again.errors], []);
    },
  },
  {
    name: "a place is merged into another from its editor: its events link to the other, then it is gone",
    async run(d, { tag }) {
      const old = (await d.api("POST", "entities", { kind: "place", name: `${tag} Sherman Theater` })).id;
      const found = (await d.api("POST", "entities", { kind: "place", name: `${tag} Sherman Theater (Stroudsburg)` })).id;
      const show = (await d.api("POST", "events", { title: `${tag} A show`, start: "2004-06", lane: "life", source: "from-test", links: [{ entity_id: old, role: "place" }] })).id;
      const page = await d.open(DESKTOP, `${at("entry", old)}/edit`);
      await page.getByRole("button", { name: "More options" }).click(T);
      await page.getByText("1 event links to it.").waitFor(T);
      await page.getByRole("button", { name: "Merge into…" }).click();
      const pick = page.getByLabel("Merge into", { exact: true });
      await pick.fill(`${tag} Sherman Theater (Str`);
      await page.getByRole("option", { name: `${tag} Sherman Theater (Stroudsburg)` }).click(T);
      page.once("dialog", (dlg) => dlg.accept());
      await page.getByRole("button", { name: "Merge", exact: true }).click();
      await page.waitForFunction(() => /\/notes(\?|\/|$)/.test(location.pathname), null, T);
      const ev = await d.api("GET", `events/${encodeURIComponent(show)}`);
      assert.deepEqual(ev.links.map((l) => l.entity_id), [found]);
      assert.ok(!(await d.api("GET", "entities")).some((e) => e.id === old), "the old place is deleted");
      assert.deepEqual(page.errors, []);
    },
  },
  {
    name: "a to-do is added on a place's own page, inside it",
    async run(d, { tag }) {
      const place = (await d.api("POST", "entities", { kind: "place", name: `${tag} Hall` })).id;
      const page = await d.open(DESKTOP, at("entry", place));
      const add = page.getByRole("form", { name: "Add" });
      await add.getByRole("textbox", { name: "Name" }).fill(`${tag} Book the hall`);
      await add.getByRole("button", { name: "Add" }).click();
      await page.getByRole("link", { name: `${tag} Book the hall` }).first().waitFor(T);
      const kids = (await d.api("GET", `tree/${encodeURIComponent(place)}`)).children;
      assert.deepEqual(kids.map((k) => [k.kind, k.name]), [["todo", `${tag} Book the hall`]]);
      assert.deepEqual(page.errors, []);
    },
  },
  {
    name: "a page is deleted from its editor, and what was inside it moves up",
    async run(d, { tag }) {
      const shed = (await d.api("POST", "entities", { kind: "project", name: `${tag} Old shed` })).id;
      const todo = (await d.api("POST", "entities", { kind: "todo", name: `${tag} Paint it`, parent_id: shed })).id;
      const page = await d.open(DESKTOP, `${at("entry", shed)}/edit`);
      await page.getByRole("button", { name: "More options" }).click(T);
      await page.getByText("1 entry sits inside it.").waitFor(T);
      page.once("dialog", (dlg) => dlg.accept());
      await page.getByRole("button", { name: "Delete this page…" }).click();
      await page.waitForFunction(() => /\/notes(\?|\/|$)/.test(location.pathname), null, T);
      assert.equal((await d.api("GET", `entities/${encodeURIComponent(todo)}`)).project ?? null, null, "the to-do moved to the top level");
      assert.deepEqual(page.errors, []);
    },
  },
  {
    name: "an event is edited on its page, and the change is kept",
    async run(d, { tag, ids }) {
      const page = await d.open(DESKTOP, at("event", ids.job));
      await page.getByRole("heading", { name: `${tag} Started a job`, level: 2 }).waitFor(T);
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await page.waitForFunction(() => document.querySelector('input[aria-label="Title"]')?.value);
      await page.getByLabel("Title", { exact: true }).fill(`${tag} Started a new job`);
      await page.getByLabel("Summary", { exact: true }).fill("Moved to a team that builds things.");
      await page.getByRole("button", { name: "Save" }).click();
      await page.getByRole("heading", { name: `${tag} Started a new job`, level: 2 }).waitFor(T);
      await page.getByText("Moved to a team that builds things.").first().waitFor();
      const kept = await d.api("GET", `events/${encodeURIComponent(ids.job)}`);
      assert.equal(kept.title, `${tag} Started a new job`);
      assert.equal(kept.summary, "Moved to a team that builds things.");
      assert.equal(kept.lane, "career", "what was not touched stays");
      assert.equal(kept.start, "2018-03");
      await page.reload();
      await page.getByRole("heading", { name: `${tag} Started a new job`, level: 2 }).waitFor(T);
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
      const box = page.getByLabel("Search events, people and places");
      await box.fill(word, T);
      await page.getByRole("option", { name: new RegExp(`${tag} ${word} hut`) }).waitFor(T);
      await page.getByRole("option", { name: new RegExp(`${tag} Climbed ${word} hill`) }).click();
      await page.getByRole("heading", { name: `${tag} Climbed ${word} hill`, level: 2 }).waitFor(T);
      await box.fill(word);
      await page.getByRole("option", { name: new RegExp(`${tag} ${word} hut`) }).waitFor(T);
      await box.press("Enter");
      await page.getByRole("heading", { name: `Search: ${word}` }).waitFor(T);
      await page.getByRole("link", { name: `${tag} Climbed ${word} hill` }).first().waitFor();
      await page.getByRole("link", { name: `${tag} ${word} hut` }).first().waitFor();
      // (search is also by meaning where the backend can, so other entries may be listed with these, in any order: no more is asserted)
      assert.deepEqual(page.errors, []);
    },
  },
  {
    name: "a line added to the journal is listed there, stays out of the timeline's list, and joins it when made important",
    async run(d, { tag }) {
      const page = await d.open(DESKTOP, "/timeline/journal");
      const box = page.getByRole("textbox", { name: "What happened" });
      await box.waitFor(T);
      await box.fill(`${tag} Took Daisy to the pool`);
      await box.press("Enter");
      const entry = page.getByRole("list", { name: "Journal, Today" }).getByRole("link", { name: `${tag} Took Daisy to the pool` });
      await entry.waitFor(T);
      const views = page.getByRole("group", { name: "Timeline view" });
      await views.getByRole("button", { name: "List" }).click();
      await page.getByRole("button", { name: "Add event" }).waitFor(T);
      assert.equal(await page.getByRole("link", { name: `${tag} Took Daisy to the pool` }).count(), 0, "not in the timeline's list");
      await views.getByRole("button", { name: "Journal" }).click();
      await page.getByRole("button", { name: `Make ${tag} Took Daisy to the pool important` }).click(T);
      await entry.waitFor({ state: "detached" });
      await views.getByRole("button", { name: "List" }).click();
      await page.getByRole("link", { name: `${tag} Took Daisy to the pool` }).waitFor(T);
      assert.deepEqual(page.errors, []);
    },
  },
  {
    name: "Recent changes lists an edit, and Undo (where offered) puts it back",
    async run(d, { tag }) {
      const e = await d.api("POST", "events", { title: `${tag} Moved house`, start: "2012", lane: "life", importance: 6, source: "from-test" });
      await d.api("PATCH", `events/${encodeURIComponent(e.id)}`, { title: `${tag} Moved to the coast` });
      const page = await d.open(DESKTOP, "/changes");
      const card = page.getByRole("listitem").filter({ hasText: `${tag} Moved to the coast` }).first();
      await card.waitFor(T);
      assert.match(await card.innerText(), /Edited/);
      if (!d.offers.has("undo")) {
        assert.equal(await page.getByRole("button", { name: "Undo" }).count(), 0, "no Undo where it is not offered");
        assert.deepEqual(page.errors, []);
        return;
      }
      await card.getByRole("button", { name: "Undo" }).click();
      await page.getByRole("listitem").filter({ hasText: `${tag} Moved to the coast` }).filter({ hasText: "Undone" }).first().waitFor(T);
      assert.equal((await d.api("GET", `events/${encodeURIComponent(e.id)}`)).title, `${tag} Moved house`, "the title is back");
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
      const page = await d.open(DESKTOP, "/settings?tab=usage");
      await page.getByText(/searches found nothing/).waitFor(T);
      await page.getByRole("table").getByText(`${tag} Garden`).first().waitFor();
      await page.getByRole("table").getByText(session).first().waitFor();
      assert.deepEqual(page.errors, []);
    },
  },
  {
    name: "a picture is added to an event, shown, and removed",
    needs: "pictures",
    async run(d, { tag, ids }, { file }) {
      const page = await d.open(DESKTOP, at("event", ids.born));
      await page.getByRole("heading", { name: `${tag} Born`, level: 2 }).waitFor(T);
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Add picture" }).click();
      await (await chooser).setFiles(file);
      const img = page.getByLabel("Picture", { exact: true });
      await img.waitFor(T);
      await page.getByRole("button", { name: "Remove picture" }).waitFor();
      await page.reload();
      await img.waitFor(T);
      page.on("dialog", (dlg) => void dlg.accept());
      await page.getByRole("button", { name: "Remove picture" }).click();
      await page.getByRole("button", { name: "Add picture" }).waitFor(T);
      await page.reload();
      await page.getByRole("button", { name: "Add picture" }).waitFor(T);
      assert.equal(await img.count(), 0, "it stays removed");
      assert.deepEqual(page.errors, []);
    },
  },
];

/**
 * Register every scenario as a node:test test. `hooks` is node:test's { before, afterEach }; `driver()` resolves to the driver
 * once it is ready (node:test may run several `before` hooks at once, so the caller's setup cannot be assumed done when this
 * module's hook runs: the driver promise waits for it). `skip` (a reason) skips them all; `prefix` starts each test's name.
 * Returns { tag, ids }: the tag the seeded names start with (known at once) and their ids (after `before`).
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
