// Lane manager, a section of the Settings page (hosted app): add a custom lane, rename, recolor, reorder, hide or unhide, and delete a custom
// lane. Built-in lanes can be renamed, recolored, reordered and hidden, never deleted. The server enforces the rules
// (a lane with events cannot be deleted); its message is shown as is.
import { api } from "./api.js";
import { allLanes, setLanes, type LaneDef } from "./lanes.js";
import { escapeHtml } from "./markdown.js";
import { caps } from "./host.js";

const HEX = /^#[0-9a-f]{6}$/i;

/** The color a lane is drawn in now (its own, or the stylesheet's default), as #rrggbb for a color input. */
function shownColor(l: LaneDef): string {
  if (l.color && HEX.test(l.color)) return l.color;
  const probe = document.createElement("span");
  probe.className = `lane-${l.key}`;
  probe.style.display = "none";
  document.body.appendChild(probe);
  const v = getComputedStyle(probe).getPropertyValue("--lane").trim();
  probe.remove();
  return HEX.test(v) ? v : "#888888";
}

/** Build the lane manager inside `root`. `onChange` runs after every change, once the new lanes are applied: redraw toggles, graph, feed.
 *  Returns a function that redraws the list from the lanes currently loaded. */
export function mountLaneManager(root: HTMLElement, onChange: () => Promise<void>): () => void {
  root.innerHTML = `<p class="hint">Lanes group the events in the namespace you are viewing. Hiding a lane keeps it out of the graph, feed and pickers; its events stay. A lane with events can't be deleted${caps().builtin_lanes_deletable ? "" : ", and the built-in lanes can only be hidden"}.</p>
    <p class="ns-error lanes-error" role="alert" hidden></p>
    <ul class="lanes-list"></ul>
    <form class="lane-add">
      <input type="color" class="lane-add-color" value="#7b61c9" aria-label="Color for the new lane">
      <input class="lane-add-label" maxlength="40" placeholder="New lane, e.g. Gifts" aria-label="Name of the new lane" autocomplete="off" required>
      <button type="submit">Add lane</button>
    </form>`;
  const q = <T extends HTMLElement>(sel: string) => root.querySelector(sel) as T;
  const list = q("ul.lanes-list"), err = q("p.lanes-error"), form = q<HTMLFormElement>("form.lane-add");
  let busy = false;

  const fail = (e: unknown) => { err.textContent = (e as Error).message; err.hidden = false; };

  /** Run one write, reload the lanes, redraw the app and this list. Errors are shown in the dialog. */
  async function change(write: () => Promise<void>) {
    if (busy) return;
    busy = true; err.hidden = true;
    try {
      await write();
      setLanes(await api.lanes());
      await onChange();
    } catch (e) { fail(e); try { setLanes(await api.lanes()); } catch { /* keep what is shown */ } }
    finally { busy = false; render(); }
  }

  function render() {
    const lanes = allLanes();
    list.innerHTML = lanes.map((l, i) => `<li class="lane-row" data-key="${escapeHtml(l.key)}">
      <input type="color" class="lane-color" value="${shownColor(l)}" aria-label="Color of ${escapeHtml(l.label)}">
      <input type="text" class="lane-label" value="${escapeHtml(l.label)}" maxlength="40" aria-label="Name of lane ${escapeHtml(l.key)}">
      <span class="lane-tag">${l.builtin ? "built-in" : "custom"}</span>
      <span class="lane-actions">
        <button type="button" data-act="up" aria-label="Move ${escapeHtml(l.label)} up"${i === 0 ? " disabled" : ""}>↑</button>
        <button type="button" data-act="down" aria-label="Move ${escapeHtml(l.label)} down"${i === lanes.length - 1 ? " disabled" : ""}>↓</button>
        <button type="button" data-act="hide" aria-pressed="${l.hidden}">${l.hidden ? "Show" : "Hide"}</button>
        ${l.color ? `<button type="button" data-act="reset" title="Back to the default color">Reset color</button>` : ""}
        ${l.builtin && !caps().builtin_lanes_deletable ? "" : `<button type="button" data-act="delete" class="danger">Delete</button>`}
      </span></li>`).join("");
    list.querySelectorAll("li").forEach((li) => li.classList.toggle("lane-is-hidden", allLanes().find((l) => l.key === li.dataset.key)?.hidden === true));
  }

  list.addEventListener("click", (ev) => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>("button[data-act]");
    const key = btn?.closest<HTMLElement>("li")?.dataset.key;
    if (!btn || !key) return;
    const lanes = allLanes(), i = lanes.findIndex((l) => l.key === key), lane = lanes[i];
    switch (btn.dataset.act) {
      case "up": case "down": {
        const j = btn.dataset.act === "up" ? i - 1 : i + 1;
        if (j < 0 || j >= lanes.length) return;
        const keys = lanes.map((l) => l.key);
        [keys[i], keys[j]] = [keys[j], keys[i]];
        void change(() => api.reorderLanes(keys));
        break;
      }
      case "hide": void change(() => api.updateLane(key, { hidden: !lane.hidden })); break;
      case "reset": void change(() => api.updateLane(key, { color: null })); break;
      case "delete":
        if (confirm(`Delete the lane "${lane.label}"? This can't be undone.`)) void change(() => api.deleteLane(key));
        break;
    }
  });

  // Rename and recolor apply when the field is committed (blur/Enter, or the color picker closing).
  list.addEventListener("change", (ev) => {
    const el = ev.target as HTMLInputElement;
    const key = el.closest<HTMLElement>("li")?.dataset.key;
    const lane = allLanes().find((l) => l.key === key);
    if (!key || !lane) return;
    if (el.classList.contains("lane-label")) {
      const label = el.value.trim();
      if (!label) { el.value = lane.label; return; }
      if (label !== lane.label) void change(() => api.updateLane(key, { label }));
    } else if (el.classList.contains("lane-color")) {
      void change(() => api.updateLane(key, { color: el.value }));
    }
  });
  list.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && (ev.target as HTMLElement).classList.contains("lane-label")) (ev.target as HTMLInputElement).blur();
  });

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const name = q<HTMLInputElement>(".lane-add-label"), color = q<HTMLInputElement>(".lane-add-color");
    const label = name.value.trim();
    if (!label) return;
    void change(async () => {
      await api.addLane(label, color.dataset.set ? color.value : null);
      name.value = ""; delete color.dataset.set;
    });
  });
  q(".lane-add-color").addEventListener("input", (ev) => { (ev.target as HTMLInputElement).dataset.set = "1"; });

  render();
  return () => { err.hidden = true; render(); };
}
