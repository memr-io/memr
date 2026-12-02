// Settings: a dialog with a tab bar. The core brings Lanes and (self-hosted) About; a host adds its own tabs (hosted: profile,
// spaces and members, connected apps, your data, plan and billing) through `Extensions.settingsTabs`. Every write goes through
// `api`; the service enforces who may do what, and its message is shown as is.
import {
  about, checkNow, connectToken, describeUpdates, ENABLE_UPDATER, MANUAL_COMMANDS, setAutoUpgrade, updatesView, upgradeNow, type UpdatesView,
} from "./about.js";
import { api, ApiError } from "./api.js";
import { caps, ext, type SettingsTab } from "./host.js";
import { mountLaneManager } from "./lanes-ui.js";
import { escapeHtml } from "./markdown.js";

const msg = (e: unknown) => (e instanceof ApiError ? e.problems.join("; ") : (e as Error).message);

export function initSettings(onLanesChange: () => Promise<void>) {
  const dlg = document.getElementById("settings-dialog") as HTMLDialogElement;
  const nav = dlg.querySelector<HTMLElement>(".settings-tabs")!;
  const body = dlg.querySelector<HTMLElement>(".settings-body")!;
  let redrawLanes: (() => void) | null = null;

  const lanesTab: SettingsTab = {
    id: "lanes", label: "Lanes",
    async render(pane) {
      if (!redrawLanes) redrawLanes = mountLaneManager(pane, onLanesChange); else redrawLanes();
      const scope = await ext().laneScope?.().catch(() => null);
      let el = pane.querySelector<HTMLElement>(".lane-scope");
      if (!el) { el = document.createElement("p"); el.className = "lane-scope"; pane.prepend(el); }
      el.textContent = scope ?? "";
    },
  };
  const connectTab: SettingsTab = { id: "connect", label: "Connect", render: renderConnect };
  const aboutTab: SettingsTab = { id: "about", label: "About", render: renderAbout };
  // A host's tabs come first (the person's own account before the lanes), then Lanes, then Connect and About (self-hosted).
  const tabs: SettingsTab[] = [...(ext().settingsTabs ?? []), lanesTab, ...(caps().mode === "selfhost" ? [connectTab, aboutTab] : [])];
  const panes = new Map<string, HTMLElement>(tabs.map((t) => {
    const pane = document.createElement("section");
    pane.dataset.pane = t.id; pane.hidden = true;
    body.append(pane);
    return [t.id, pane];
  }));
  let current = tabs[0].id;

  nav.innerHTML = tabs.map((t) => `<button type="button" role="tab" data-tab="${escapeHtml(t.id)}">${escapeHtml(t.label)}</button>`).join("");
  nav.addEventListener("click", (ev) => {
    const t = (ev.target as HTMLElement).closest<HTMLButtonElement>("button[data-tab]")?.dataset.tab;
    if (t) show(t);
  });
  dlg.querySelector(".settings-close")!.addEventListener("click", () => dlg.close());

  /** Show a note under a form: ok = green confirmation, otherwise an error. */
  const note = (pane: HTMLElement, text: string, ok = false) => {
    const el = pane.querySelector<HTMLElement>(".settings-note");
    if (!el) return;
    el.textContent = text; el.hidden = !text; el.classList.toggle("ns-error", !ok); el.classList.toggle("ns-ok", ok);
  };

  function show(id: string, withArgs = new URLSearchParams()) {
    const tab = tabs.find((t) => t.id === id) ?? tabs[0];
    current = tab.id;
    nav.querySelectorAll("button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === tab.id)));
    for (const [k, el] of panes) el.hidden = k !== tab.id;
    void Promise.resolve(tab.render(panes.get(tab.id)!, { note, close: () => dlg.close() }, withArgs)).catch((e) => {
      panes.get(tab.id)!.innerHTML = `<p class="ns-error">${escapeHtml(msg(e))}</p>`;
    });
  }

  // -- connect (self-hosted): what an MCP client needs to reach this install ------------
  async function renderConnect(pane: HTMLElement) {
    const token = await connectToken();
    const url = `${location.origin}/mcp`;
    if (token === null) {
      pane.innerHTML = `<div class="settings-form"><h3>Connect an assistant</h3>
        <p>Any app that speaks MCP over HTTP can use your notes. Give it this address:</p><pre class="about-cmd">${escapeHtml(url)}</pre>
        <p class="hint">This install is set to need no sign-in, so there is no token.</p></div>`;
      return;
    }
    const cmd = `claude mcp add --transport http memr ${url} --header "Authorization: Bearer ${token}"`;
    const json = JSON.stringify({ mcpServers: { memr: { type: "http", url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2);
    pane.innerHTML = `<div class="settings-form"><h3>Connect an assistant</h3>
      <p>Any app that speaks MCP over HTTP can read and write your notes here. Give it the address and send the access token as a bearer token.</p>
      <h3>Address</h3><pre class="about-cmd" data-copy>${escapeHtml(url)}</pre>
      <h3>Access token</h3><pre class="about-cmd" data-copy>${escapeHtml(token)}</pre>
      <p class="hint">Header to send: <code>Authorization: Bearer &lt;token&gt;</code>. The token is a secret: anyone who has it can read and change everything here. The same token is also shown by <code>memrd token</code>.</p>
      <h3>Ready-made settings</h3>
      <p class="hint">A command-line client (Claude Code):</p><pre class="about-cmd" data-copy>${escapeHtml(cmd)}</pre>
      <p class="hint">A client with a JSON settings file:</p><pre class="about-cmd" data-copy>${escapeHtml(json)}</pre>
      <p class="hint">Most apps take just the address and the token, in whatever form their own "add a custom MCP server" screen asks. This address only works from machines that can reach this one: from another device, replace the host with a name or address that reaches this machine.</p>
      <p><span class="about-result" role="status"></span></p></div>`;
    const out = pane.querySelector<HTMLElement>(".about-result")!;
    // click a box to copy it
    pane.querySelectorAll<HTMLElement>("pre[data-copy]").forEach((el) => {
      el.title = "Click to copy"; el.style.cursor = "copy";
      el.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(el.textContent ?? ""); out.textContent = "Copied."; }
        catch { out.textContent = "Select the text and copy it by hand."; }
      });
    });
  }

  // -- about (self-hosted): which version this is, whether a newer one exists, and how it gets installed ------------
  async function renderAbout(pane: HTMLElement) {
    const { version } = await about();
    pane.innerHTML = `<div class="settings-form"><h3>memr self-hosted</h3>
      <p>Version <strong>${escapeHtml(version ?? "unknown")}</strong></p>
      <h3>Updates</h3>
      <p class="upd-headline" role="status">Looking…</p>
      <p class="upd-detail hint"></p>
      <p class="upd-problem ns-error" hidden></p>
      <p><button type="button" class="upd-check">Check now</button> <button type="button" class="upd-now" hidden>Upgrade now</button></p>
      <label class="toggle"><input type="checkbox" class="upd-auto"> Upgrade automatically</label>
      <p class="hint upd-auto-hint"></p>
      <div class="upd-manual" hidden>
        <p class="hint upd-why"></p>
        <p class="hint">Upgrade by hand. Installed from the published images:</p>
        <pre class="about-cmd">${escapeHtml(MANUAL_COMMANDS.images)}</pre>
        <p class="hint">Running from a clone of the repository:</p>
        <pre class="about-cmd">${escapeHtml(MANUAL_COMMANDS.clone)}</pre>
        <p class="hint">To let the app install new versions instead, add this line to the <code>.env</code> beside your compose file and run <code>docker compose up -d</code> (with the published compose file, from <code>memrd compose</code>):</p>
        <pre class="about-cmd">${escapeHtml(ENABLE_UPDATER)}</pre>
      </div>
      <h3>How it works</h3>
      <p class="hint">About twice a day the service asks the public image registry (ghcr.io) which versions exist. That is a plain download of a list of version numbers: nothing about you or this install is sent, and the registry sees the address of this machine like any download. Your data lives in the database volume and is not touched by looking.</p>
      <p class="hint">Installing is done by a separate, optional updater container, the only one with access to Docker. It checks that the new image was signed by this project's release workflow, backs the database up, replaces only the memr service, and goes back to the old version if the new one does not start. With it off, nothing is installed without you.</p></div>`;
    const q = <T extends HTMLElement>(sel: string) => pane.querySelector<T>(sel)!;
    const headline = q("p.upd-headline"), detail = q("p.upd-detail"), problem = q("p.upd-problem");
    const checkBtn = q<HTMLButtonElement>(".upd-check"), nowBtn = q<HTMLButtonElement>(".upd-now");
    const autoBox = q<HTMLInputElement>(".upd-auto"), autoHint = q(".upd-auto-hint");
    const manual = q(".upd-manual"), why = q(".upd-why");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let before: string | null = null;

    const paint = (v: UpdatesView) => {
      const d = describeUpdates(v, Math.floor(Date.now() / 1000));
      headline.textContent = d.headline;
      detail.textContent = [d.checked, d.failure].filter(Boolean).join(" ");
      problem.textContent = d.problem; problem.hidden = !d.problem;
      nowBtn.hidden = !d.canUpgrade;
      checkBtn.disabled = d.busy;
      autoBox.checked = v.auto;
      autoHint.textContent = v.auto && !v.upgrader.available
        ? "On. It takes effect once the updater is running."
        : v.auto ? "On: a new version is installed as soon as it is found." : "Off: you press the button when you want a new version.";
      manual.hidden = v.upgrader.available || v.upgrader.busy; // the commands, for an install with nobody to install it
      why.textContent = d.noUpdater;
      // while an upgrade runs, follow it: the service restarts, so the page loads again once it is back on the new version
      clearTimeout(timer);
      if (d.busy) timer = setTimeout(follow, 3000);
    };
    async function follow() {
      if (!pane.isConnected) return;
      try {
        const v = await updatesView();
        if (before !== null && v.current !== before) { location.reload(); return; }
        paint(v);
      } catch { headline.textContent = "Restarting…"; timer = setTimeout(follow, 3000); }
    }
    const act = async (btn: HTMLButtonElement, run: () => Promise<UpdatesView>) => {
      btn.disabled = true; problem.hidden = true;
      try { paint(await run()); }
      catch (e) { problem.textContent = (e as Error).message; problem.hidden = false; }
      finally { btn.disabled = false; }
    };
    checkBtn.addEventListener("click", () => { headline.textContent = "Checking…"; void act(checkBtn, checkNow); });
    nowBtn.addEventListener("click", () => void act(nowBtn, upgradeNow));
    autoBox.addEventListener("change", async () => {
      const on = autoBox.checked; autoBox.disabled = true; problem.hidden = true;
      try { paint(await setAutoUpgrade(on)); }
      catch (e) { autoBox.checked = !on; problem.textContent = (e as Error).message; problem.hidden = false; }
      finally { autoBox.disabled = false; }
    });
    try { const v = await updatesView(); before = v.current; paint(v); }
    catch (e) { headline.textContent = `Couldn't read the update status: ${(e as Error).message}`; }
  }

  /** Open the page, optionally on a given tab. */
  const open = (id: string = current, withArgs = new URLSearchParams()) => {
    document.dispatchEvent(new CustomEvent("memr:close-sheets")); // the page closes any sheet; this does not touch its flags
    show(id, withArgs);
    if (!dlg.open) dlg.showModal();
  };
  // An address can open a tab: `?settings=plan` (what a host's checkout returns to), or whatever a tab's `opensOn` claims
  // (hosted: `?invite=CODE` opens Spaces). The parameters it used are handed to the tab, then removed from the address.
  try {
    const u = new URL(location.href);
    const want = u.searchParams.get("settings");
    const byArgs = tabs.find((t) => t.opensOn?.(u.searchParams));
    const startTab = want && tabs.some((t) => t.id === want) ? want : byArgs?.id;
    if (startTab) {
      const used = new URLSearchParams(u.searchParams);
      for (const k of ["settings", "plan", "checkout"]) u.searchParams.delete(k);
      if (byArgs) u.searchParams.delete("invite");
      history.replaceState(null, "", u.pathname + u.search + u.hash);
      setTimeout(() => open(startTab, used), 0);
    }
  } catch { /* no URL support */ }
  // Anything in the app can link here: <a data-open-settings="plan">.
  document.addEventListener("click", (ev) => {
    const a = (ev.target as HTMLElement).closest<HTMLElement>("[data-open-settings]");
    if (!a) return;
    ev.preventDefault();
    open(a.dataset.openSettings || tabs[0].id);
  });
  return open;
}
