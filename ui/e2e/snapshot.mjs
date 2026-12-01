// node e2e/snapshot.mjs out.json : renders each Tasks view against the sample data and writes the HTML, so a refactor of the
// notes rendering can be diffed against the version before it (git stash / checkout the older commit, run, run again, diff).
import { writeFileSync } from "node:fs";
import { PHONE, DESKTOP, goto, open, startHarness, sleep } from "./helpers.mjs";
const h = await startHarness();
const out = {};
for (const device of [DESKTOP, PHONE]) {
  const page = await open(h, { device, wait: true });
  const grab = async (name) => { await sleep(250); out[`${device.name}/${name}`] = await page.evaluate(() => document.getElementById("tasks").innerHTML); };
  const click = async (sel) => { await page.locator(sel).first().click(); await sleep(250); };
  await grab("todo-open");
  for (const v of ["plan", "done", "open"]) { await click(`#tasks [data-todo-view=${v}]`); await grab(`todo-${v}`); }
  for (const w of ["kyle", "claude", ""]) { const b = page.locator(`#tasks [data-todo-who="${w}"]`); if (await b.count()) { await b.first().click(); await grab(`who-${w || "all"}`); } }
  await goto(page, device, "projects"); await sleep(250); await grab("projects");
  await click("#tasks .project-list .note-title"); await grab("project-page-tree");
  for (const v of ["open", "plan", "done"]) { await click(`#tasks [data-todo-view=${v}]`); await grab(`project-${v}`); }
  await click("#tasks [data-project-back]"); await grab("projects-again");
  await goto(page, device, "notes"); await sleep(250); await grab("notes");
  for (const k of ["memory", "topic", "goal", "scratch"]) { const b = page.locator(`#tasks .note-kinds [data-notes-kind=${k}]`); if (await b.count()) { await b.first().click(); await grab(`notes-${k}`); } }
  await page.context().close();
}
writeFileSync(process.argv[2], JSON.stringify(out, null, 1));
console.log(Object.keys(out).length, "views");
await h.close();
