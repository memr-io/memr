// Settings: a dialog with a tab bar. The core brings Lanes and (self-hosted) About; a host adds its own tabs (hosted: profile,
// spaces and members, connected apps, your data, plan and billing) through `Extensions.settingsTabs`. Every write goes through
// `api`; the service enforces who may do what, and its message is shown as is.
import {
  about, checkNow, connectToken, describeUpdates, ENABLE_UPDATER, MANUAL_COMMANDS, manualImagesCommand, setAutoUpgrade, updatesView, upgradeNow, upgradeSteps, type UpdatesView, type UpgradeStage,
} from "./about.js";
import { api, ApiError } from "./api.js";
import { BUNDLE_URL, describeImport, exportAll, exportFileName, importerFor, saveFile, saveUrl, type ImportReport } from "./export.js";
import { caps, ext, type SettingsTab } from "./host.js";
import { mountLaneManager } from "./lanes-ui.js";
import { applyName, displayName, MAX_NAME, setInstallName } from "./install-name.js";
import { connectionView, describeConnection, disconnect, startConnecting, type ConnectionView } from "./memrio.js";
import { escapeHtml } from "./markdown.js";
import { hasUsageReport, renderUsage } from "./usage.js";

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
  const memrioTab: SettingsTab = { id: "memrio", label: "memr.io", render: renderMemrio };
  const aboutTab: SettingsTab = { id: "about", label: "About", render: renderAbout };
  const dataTab: SettingsTab = { id: "data", label: "Your data", render: renderData };
  const usageTab: SettingsTab = { id: "usage", label: "Usage", render: (pane) => renderUsage(pane) };
  // A host's tabs come first (the person's own account before the lanes), then Lanes, then Connect and About (self-hosted).
  const tabs: SettingsTab[] = [...(ext().settingsTabs ?? []), lanesTab, ...(hasUsageReport() ? [usageTab] : []), ...(caps().mode === "selfhost" ? [dataTab, connectTab, memrioTab, aboutTab] : [])];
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

  // -- your data (self-hosted): export everything as one file, import one ----------------------------------------------------------
  function renderData(pane: HTMLElement) {
    pane.innerHTML = `<div class="settings-form"><h3>Export</h3>
      <p>Download your entries, links, lanes and change history as one JSON file, or as a .zip of that file and your pictures.</p>
      <p><button type="button" class="data-export">Download export</button> <button type="button" class="data-export-zip">Download with pictures (.zip)</button></p>
      <p class="settings-note" role="status" hidden></p>
      <p class="hint">The JSON file leaves picture files out; the .zip has them. Deleted entries are left out of both. The file holds everything you have written, so keep it somewhere private.</p>
      <h3>Import</h3>
      <p>Add the contents of an export file to this install: a .json file from here or from the memr.io app, or a .zip with pictures from here.</p>
      <p><input type="file" class="data-file" accept=".json,.zip,application/json,application/zip" aria-label="Export file to import"></p>
      <div class="data-preview" role="status"></div>
      <p><button type="button" class="data-import" hidden>Import</button></p>
      <p class="hint">Importing only adds: entries already here are not changed. Change history is not brought over, and pictures only from a .zip. A large file can take a few minutes, and the app waits until it is done.</p></div>`;
    wireImport(pane);
    const button = pane.querySelector<HTMLButtonElement>(".data-export")!;
    button.addEventListener("click", async () => {
      button.disabled = true;
      note(pane, "Preparing the file…", true);
      try {
        const x = await exportAll();
        saveFile(exportFileName(x), JSON.stringify(x));
        note(pane, `Downloaded ${x.counts.entries} entries and ${x.counts.links} links.`, true);
      } catch (e) {
        note(pane, msg(e));
      }
      button.disabled = false;
    });
    pane.querySelector<HTMLButtonElement>(".data-export-zip")!.addEventListener("click", () => {
      saveUrl(BUNDLE_URL);
      note(pane, "Your browser is downloading the .zip.", true);
    });
  }

  /** Pick a file, see what it would add (a dry run), then confirm. */
  function wireImport(pane: HTMLElement) {
    const file = pane.querySelector<HTMLInputElement>(".data-file")!;
    const preview = pane.querySelector<HTMLElement>(".data-preview")!;
    const go = pane.querySelector<HTMLButtonElement>(".data-import")!;
    let send: ((dryRun: boolean) => Promise<ImportReport>) | null = null;
    const say = (lines: string[], bad = false) => {
      preview.innerHTML = lines.map((t) => `<p class="${bad ? "ns-error" : ""}">${escapeHtml(t)}</p>`).join("");
    };
    file.addEventListener("change", async () => {
      send = null;
      go.hidden = true;
      say([]);
      const picked = file.files?.[0];
      if (!picked) return;
      file.disabled = true;
      say(["Reading the file…"]);
      try {
        const importer = await importerFor(picked);
        const r = await importer(true);
        say(describeImport(r, false));
        send = importer;
        go.hidden = r.added === 0 && r.links === 0;
      } catch (e) {
        say([msg(e)], true);
      }
      file.disabled = false;
    });
    go.addEventListener("click", async () => {
      if (!send) return;
      go.disabled = file.disabled = true;
      say(["Importing…"]);
      try {
        const r = await send(false);
        say(describeImport(r, true));
        go.hidden = true;
        file.value = "";
        await onLanesChange(); // reloads lanes, entries and the page behind the dialog
      } catch (e) {
        say([msg(e)], true);
      }
      go.disabled = file.disabled = false;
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

  // -- memr.io (self-hosted): connect this install to a memr.io account (optional) -----------------------------------
  async function renderMemrio(pane: HTMLElement) {
    pane.innerHTML = `<div class="settings-form"><h3>memr.io</h3><p class="memrio-headline" role="status">Checking…</p>
      <div class="memrio-details"></div><div class="memrio-code" hidden></div>
      <p><button type="button" class="memrio-connect" hidden>Connect to memr.io</button>
      <button type="button" class="memrio-disconnect" hidden>Disconnect</button>
      <button type="button" class="memrio-forget" hidden>Forget the license here only</button></p>
      <p class="ns-error memrio-problem" hidden></p>
      <p class="hint">The connection is optional: this install keeps all your notes on your own machine and works fully without it. Connecting lets memr.io check that this install belongs to your account; with the self-hosted plan it also lets Claude reach this install from anywhere. Nothing you have written is sent to memr.io to connect.</p></div>`;
    const q = <T extends HTMLElement>(sel: string) => pane.querySelector<T>(sel)!;
    const headline = q(".memrio-headline"), details = q(".memrio-details"), code = q(".memrio-code");
    const connectBtn = q<HTMLButtonElement>(".memrio-connect"), offBtn = q<HTMLButtonElement>(".memrio-disconnect");
    const forgetBtn = q<HTMLButtonElement>(".memrio-forget"), problem = q(".memrio-problem");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const paint = (v: ConnectionView) => {
      const now = Math.floor(Date.now() / 1000);
      const d = describeConnection(v, now);
      headline.textContent = d.headline;
      details.innerHTML = d.details.map((t) => `<p>${escapeHtml(t)}</p>`).join("")
        // connected without the tunnel: the plan that turns it on is bought on memr.io, in the account's Self-hosted installs tab
        + (v.state !== "none" && v.state !== "invalid" && !v.tunnel ? `<p><a href="https://memr.io/app/?settings=installs" target="_blank" rel="noopener">Get the self-hosted plan on memr.io</a> ($4 a month).</p>` : "");
      if (v.pending && d.waiting) {
        let href = "";
        try { const u = new URL(v.pending.url); if (u.protocol === "https:" || u.protocol === "http:") href = u.href; } catch { /* not a link */ }
        code.hidden = false;
        code.innerHTML = `<p>Open ${href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener">this page on memr.io</a>` : "memr.io/activate"}, sign in, and confirm this code:</p>
          <pre class="about-cmd">${escapeHtml(v.pending.user_code)}</pre>`;
      } else code.hidden = true;
      connectBtn.hidden = !d.canConnect; offBtn.hidden = !d.canDisconnect;
      forgetBtn.hidden = true;
      problem.textContent = v.error && v.state !== "invalid" ? v.error : ""; problem.hidden = !problem.textContent;
      clearTimeout(timer);
      if (d.waiting) timer = setTimeout(follow, 3000);
    };
    async function follow() {
      if (!pane.isConnected) return;
      try { const v = await connectionView(); if (v) paint(v); } catch { timer = setTimeout(follow, 5000); }
    }
    connectBtn.addEventListener("click", async () => {
      connectBtn.disabled = true; problem.hidden = true;
      try { paint(await startConnecting()); }
      catch (e) { problem.textContent = (e as Error).message; problem.hidden = false; }
      finally { connectBtn.disabled = false; }
    });
    const off = async (localOnly: boolean) => {
      offBtn.disabled = true; forgetBtn.disabled = true; problem.hidden = true;
      try { paint(await disconnect(localOnly)); }
      catch (e) { problem.textContent = (e as Error).message; problem.hidden = false; forgetBtn.hidden = localOnly; }
      finally { offBtn.disabled = false; forgetBtn.disabled = false; }
    };
    offBtn.addEventListener("click", () => {
      if (confirm("Disconnect this install from memr.io? Your notes stay here. Claude can no longer reach it through memr.io until you connect again.")) void off(false);
    });
    forgetBtn.addEventListener("click", () => void off(true));
    try {
      const v = await connectionView();
      if (!v) { headline.textContent = "This install cannot connect to memr.io."; return; }
      paint(v);
    } catch (e) { headline.textContent = `Couldn't read the connection: ${(e as Error).message}`; }
  }

  // -- about (self-hosted): which version this is, whether a newer one exists, and how it gets installed ------------
  async function renderAbout(pane: HTMLElement) {
    const { version } = await about();
    pane.innerHTML = `<div class="settings-form"><h3>memr self-hosted</h3>
      <p>Version <strong>${escapeHtml(version ?? "unknown")}</strong></p>
      <form class="install-name-form">
        <label>Name of this install <input type="text" class="install-name" maxlength="${MAX_NAME}" placeholder="memr" autocomplete="off"></label>
        <p class="hint">Shown as the app's title, in the header and on the browser tab. Leave it empty for "memr".</p>
        <p><button type="submit">Save name</button> <span class="install-name-result" role="status"></span></p>
      </form>
      <h3>Updates</h3>
      <p class="upd-headline" role="status">Looking…</p>
      <p class="upd-detail hint"></p>
      <div class="upd-progress" hidden><div class="upd-bar" aria-hidden="true"><span></span></div><ol class="upd-steps"></ol></div>
      <p class="upd-problem ns-error" hidden></p>
      <p><button type="button" class="upd-check">Check now</button> <button type="button" class="upd-now" hidden>Upgrade now</button></p>
      <label class="toggle"><input type="checkbox" class="upd-auto" disabled> Upgrade automatically</label>
      <p class="hint upd-auto-hint"></p>
      <div class="upd-manual" hidden>
        <p class="hint upd-why"></p>
        <p class="hint">Upgrade by hand. Installed from the published images (run it in the folder of your <code>.env</code>; it first moves any version pinned there, by an earlier upgrade, to the newest one):</p>
        <pre class="about-cmd upd-images-cmd">${escapeHtml(MANUAL_COMMANDS.images)}</pre>
        <p class="hint">Running from a clone of the repository:</p>
        <pre class="about-cmd">${escapeHtml(MANUAL_COMMANDS.clone)}</pre>
        <p class="hint">To let the app install new versions instead, get the current published compose file (it includes the updater) and start it. This keeps your <code>.env</code> and your data:</p>
        <pre class="about-cmd">${escapeHtml(ENABLE_UPDATER)}</pre>
      </div>
      <h3>How it works</h3>
      <p class="hint">About twice a day the service asks the public image registry (ghcr.io) which versions exist. That is a plain download of a list of version numbers: nothing about you or this install is sent, and the registry sees the address of this machine like any download. Your data lives in the database volume and is not touched by looking.</p>
      <p class="hint">Installing is done by a separate updater container, the only one with access to Docker. It checks that the new image was signed by this project's release workflow, backs the database up, replaces the memr service, then the database image (the data is not touched) and the updater itself, and goes back to the old version if the new one does not start. Without the updater, nothing is installed unless you run the commands yourself.</p></div>`;
    const q = <T extends HTMLElement>(sel: string) => pane.querySelector<T>(sel)!;
    wireInstallName(q<HTMLFormElement>("form.install-name-form"));
    const headline = q("p.upd-headline"), detail = q("p.upd-detail"), problem = q("p.upd-problem");
    const checkBtn = q<HTMLButtonElement>(".upd-check"), nowBtn = q<HTMLButtonElement>(".upd-now");
    const autoBox = q<HTMLInputElement>(".upd-auto"), autoHint = q(".upd-auto-hint");
    const manual = q(".upd-manual"), why = q(".upd-why"), imagesCmd = q(".upd-images-cmd");
    const progress = q(".upd-progress"), steps = q("ol.upd-steps");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let before: string | null = null;

    // the animation while an upgrade runs: a moving bar and the steps, ticked off as the page sees them happen
    const showStage = (stage: UpgradeStage | null) => {
      progress.hidden = !stage;
      if (!stage) return;
      progress.dataset.stage = stage;
      steps.replaceChildren(...upgradeSteps(stage).map((s) => {
        const li = document.createElement("li");
        li.className = `upd-step ${s.state}`;
        li.textContent = s.label;
        return li;
      }));
    };

    const paint = (v: UpdatesView) => {
      const d = describeUpdates(v, Math.floor(Date.now() / 1000));
      headline.textContent = d.headline;
      detail.textContent = [d.checked, d.versions, d.failure, d.byHand].filter(Boolean).join(" ");
      problem.textContent = d.problem; problem.hidden = !d.problem;
      nowBtn.hidden = !d.canUpgrade;
      checkBtn.disabled = d.busy;
      autoBox.checked = v.auto;
      autoHint.textContent = v.auto && !v.upgrader.available
        ? "On. It takes effect once the updater is running."
        : v.auto ? "On: a new version is installed as soon as it is found." : "Off: you press the button when you want a new version.";
      manual.hidden = v.upgrader.available || v.upgrader.busy; // the commands, for an install with nobody to install it
      why.textContent = d.noUpdater;
      imagesCmd.textContent = manualImagesCommand(v.latest);
      // while an upgrade runs, follow it: the service restarts, so the page loads again once it is back on the new version
      clearTimeout(timer);
      showStage(d.busy ? "installing" : null);
      if (d.busy) timer = setTimeout(follow, 3000);
    };
    async function follow() {
      if (!pane.isConnected) return;
      try {
        const v = await updatesView();
        if (before !== null && v.current !== before) {
          headline.textContent = `Upgraded to ${v.current}.`;
          showStage("reloading");
          setTimeout(() => location.reload(), 1200); // long enough to see the last step ticked
          return;
        }
        paint(v);
      } catch { headline.textContent = "Restarting…"; showStage("restarting"); timer = setTimeout(follow, 3000); }
    }
    const act = async (btn: HTMLButtonElement, run: () => Promise<UpdatesView>) => {
      btn.disabled = true; problem.hidden = true;
      try { paint(await run()); }
      catch (e) { problem.textContent = (e as Error).message; problem.hidden = false; }
      finally { btn.disabled = false; }
    };
    checkBtn.addEventListener("click", () => { headline.textContent = "Checking…"; void act(checkBtn, checkNow); });
    nowBtn.addEventListener("click", () => { showStage("installing"); void act(nowBtn, upgradeNow); });
    autoBox.addEventListener("change", async () => {
      const on = autoBox.checked; autoBox.disabled = true; problem.hidden = true;
      try { paint(await setAutoUpgrade(on)); }
      catch (e) { autoBox.checked = !on; problem.textContent = (e as Error).message; problem.hidden = false; }
      finally { autoBox.disabled = false; }
    });
    // the box stays disabled until the saved setting is in, so it never shows "off" for an install that has it on
    try { const v = await updatesView(); before = v.current; paint(v); autoBox.disabled = false; }
    catch (e) { headline.textContent = `Couldn't read the update status: ${(e as Error).message}`; }
  }

  /** The install's name (About): shows what the service has now, saves it, and retitles the page at once. */
  function wireInstallName(form: HTMLFormElement) {
    const input = form.querySelector<HTMLInputElement>("input.install-name")!;
    const out = form.querySelector<HTMLElement>(".install-name-result")!;
    const button = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
    void fetch("/api/config", { cache: "no-store" }).then((r) => r.json()).then((c) => {
      if (!input.matches(":focus") && !input.value) input.value = typeof c.name === "string" ? c.name : "";
    }).catch(() => {});
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      button.disabled = true; out.textContent = ""; out.classList.remove("ns-error", "ns-ok");
      try {
        const name = await setInstallName(input.value);
        input.value = name ?? "";
        applyName(document, displayName({ name }));
        out.textContent = name ? "Saved." : "Saved: the app is called memr again."; out.classList.add("ns-ok");
      } catch (e) {
        out.textContent = msg(e); out.classList.add("ns-error");
      } finally { button.disabled = false; }
    });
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
