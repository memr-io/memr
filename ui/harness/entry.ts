// Renders the real LifeGraph from a fixture (a JSON array of EventSummary, with `org`), for screenshots and layout checks.
// Not part of the app bundle: `node harness/run.mjs <fixture.json> out.png [width height theme from to]`.
import { LifeGraph } from "../src/graph.js";
import { setLanes, DEFAULT_LANES } from "../src/lanes.js";

declare global { interface Window { __ready?: boolean; __graph?: LifeGraph; __stats?: unknown } }
const q = new URLSearchParams(location.search);
const YEAR = 365.25 * 86400000;
document.documentElement.dataset.theme = q.get("theme") ?? "light";
const host = document.getElementById("timeline")!;
const main = document.getElementById("m")!;
main.style.width = `${q.get("w") ?? 1280}px`;
main.style.height = `${q.get("h") ?? 760}px`;
if (q.get("panel")) {
  const panel = document.getElementById("panel")!;
  document.getElementById("panel-body")!.innerHTML = `<h2>Software Engineer, ADT</h2><p>Career · 18 May 2020 → 25 Apr 2024</p><h3>Detail</h3><p>Embedded firmware, then promoted to Senior Software Engineer II. ${"Lorem ipsum dolor sit amet. ".repeat(30)}</p>`;
  panel.hidden = false;
  document.body.classList.add("panel-open");
  const grip = document.createElement("div"); grip.className = "panel-grip"; panel.insertBefore(grip, document.getElementById("panel-body"));
}

const data = await (await fetch(q.get("fixture") ?? "fixture.json")).json();
const lanes = data.lanes ?? [...DEFAULT_LANES, { key: "books", label: "Books read", color: "#7a5c3e", position: 8, hidden: false, builtin: false }];
setLanes(lanes);
const g = new LifeGraph(host, { onSelect() {}, onRangeChange() {}, describeDates: (e) => (e.end ? `${e.start} → ${e.end}` : e.start ?? "") });
window.__graph = g;
const born = (data.events as any[]).find((e) => /^born\b/i.test(e.title))?.start ?? "1987-08-21";
g.setBirth(born);
const from = q.get("from"), to = q.get("to");
const a = from ? new Date(`${from}-01-01`) : new Date(born);
const b = to ? new Date(`${to}-01-01`) : new Date();
const pad = (b.getTime() - a.getTime()) * 0.04;
g.setWindow(new Date(a.getTime() - pad), new Date(b.getTime() + pad * 1.5));
// What the app asks for at this zoom: the same importance floor as main.ts (Auto), within the window plus a margin.
const span = g.getWindow().end.getTime() - g.getWindow().start.getTime();
const minImp = q.get("min") ? +q.get("min")! : Math.round(1 + 4 * Math.min(1, Math.log(Math.max(span / YEAR, 3) / 3) / Math.log(40 / 3)));
const w0 = g.getWindow().start.getTime() - span / 2, w1 = g.getWindow().end.getTime() + span / 2;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const picked = (data.events as any[]).filter((e) => e.importance >= minImp && e.start && e.start <= iso(w1) && (e.ongoing || (e.end ?? e.start) >= iso(w0)));
window.__stats = { minImp, loaded: picked.length };
g.setEvents(picked);
await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
window.__ready = true;
