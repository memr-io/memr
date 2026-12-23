// The self-hosted install's tabs: your data (export and import), connecting an assistant, the optional memr.io connection,
// and About (version, name, updates). They talk to memrd's own endpoints through ui/src's about, memrio and export modules.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createElement, useEffect, useRef, useState } from "react";
import { Linking, Platform, Text, View } from "react-native";
import {
  BUNDLE_URL, ENABLE_UPDATER, MANUAL_COMMANDS, MAX_NAME, about, checkNow, connectToken, connectionView, describeConnection, describeImport,
  describeUpdates, disconnect, exportAll, exportFileName, importerFor, manualImagesCommand, refreshComposeCommand, saveFile, saveUrl, setAutoUpgrade,
  caps, ext, setInstallName, startConnecting, updatesView, upgradeNow, upgradeSteps, type ConnectionView, type ImportReport, type UpdatesView, type UpgradeStage,
} from "../../core/shared";
import { Btn } from "../bits";
import { confirm } from "../confirm";
import { CheckField, Input } from "../form";
import { setBrand } from "../doc-title";
import { useTheme } from "../theme";
import { Cmd, Copy, H, P, Result, msg } from "./bits";

const web = Platform.OS === "web";
const origin = () => (globalThis as { location?: { origin: string } }).location?.origin ?? "";

// -- your data ---------------------------------------------------------------------------------------------------------------------
export function DataTab() {
  const qc = useQueryClient();
  const [note, setNote] = useState<{ text: string; ok: boolean }>({ text: "", ok: true });
  const [busy, setBusy] = useState(false);
  const [lines, setLines] = useState<{ text: string[]; bad: boolean }>({ text: [], bad: false });
  const send = useRef<((dryRun: boolean) => Promise<ImportReport>) | null>(null);
  const [canImport, setCanImport] = useState(false);
  const [fileKey, setFileKey] = useState(0);

  const download = async () => {
    setBusy(true); setNote({ text: "Preparing the file…", ok: true });
    try {
      const x = await exportAll();
      saveFile(exportFileName(x), JSON.stringify(x));
      setNote({ text: `Downloaded ${x.counts.entries} entries and ${x.counts.links} links.`, ok: true });
    } catch (e) { setNote({ text: msg(e), ok: false }); }
    setBusy(false);
  };
  const picked = async (file: Blob | undefined) => {
    send.current = null; setCanImport(false); setLines({ text: [], bad: false });
    if (!file) return;
    setBusy(true); setLines({ text: ["Reading the file…"], bad: false });
    try {
      const importer = await importerFor(file);
      const r = await importer(true);
      setLines({ text: describeImport(r, false), bad: false });
      send.current = importer;
      setCanImport(r.added > 0 || r.links > 0);
    } catch (e) { setLines({ text: [msg(e)], bad: true }); }
    setBusy(false);
  };
  const go = async () => {
    if (!send.current) return;
    setBusy(true); setLines({ text: ["Importing…"], bad: false });
    try {
      const r = await send.current(false);
      setLines({ text: describeImport(r, true), bad: false });
      setCanImport(false); setFileKey((k) => k + 1);
      await qc.invalidateQueries();
    } catch (e) { setLines({ text: [msg(e)], bad: true }); }
    setBusy(false);
  };

  if (!web) return <P tone="hint">Export and import run in the web app for now: open this install in a browser.</P>;
  return (
    <View style={{ gap: 8 }}>
      <H>Export</H>
      <P>Download your entries, links, lanes and change history as one JSON file, or as a .zip of that file and your pictures.</P>
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <Btn text="Download export" onPress={() => void download()} disabled={busy} />
        <Btn text="Download with pictures (.zip)" onPress={() => { saveUrl(BUNDLE_URL); setNote({ text: "Your browser is downloading the .zip.", ok: true }); }} />
      </View>
      <Result text={note.text} error={!note.ok} />
      <P tone="hint">The JSON file leaves picture files out; the .zip has them. Deleted entries are left out of both. The file holds everything you have written, so keep it somewhere private.</P>
      <H>Import</H>
      <P>Add the contents of an export file to this install: a .json file from here or from the memr.io app, or a .zip with pictures from here.</P>
      {createElement("input", {
        key: fileKey, type: "file", accept: ".json,.zip,application/json,application/zip", "aria-label": "Export file to import", disabled: busy,
        onChange: (e: { target: { files?: FileList | null } }) => void picked(e.target.files?.[0]),
      })}
      <View role="status" style={{ gap: 2 }}>{lines.text.map((l) => <P key={l} tone={lines.bad ? "error" : undefined}>{l}</P>)}</View>
      {canImport ? <View style={{ alignSelf: "flex-start" }}><Btn text="Import" tone="primary" onPress={() => void go()} disabled={busy} /></View> : null}
      <P tone="hint">Importing only adds: entries already here are not changed. Change history is not brought over, and pictures only from a .zip. A large file can take a few minutes, and the app waits until it is done.</P>
    </View>
  );
}

// -- connect an assistant ------------------------------------------------------------------------------------------------------------
export function ConnectTab() {
  const q = useQuery({ queryKey: ["connect-token"], queryFn: connectToken });
  const url = `${origin()}/mcp`;
  if (q.error) return <P tone="error">{msg(q.error)}</P>;
  if (q.data === undefined) return <P tone="hint">Looking…</P>;
  const token = q.data;
  if (token === null) {
    return (
      <View style={{ gap: 8 }}>
        <H>Connect an assistant</H>
        <P>Any app that speaks MCP over HTTP can use your notes. Give it this address:</P>
        <Copy label="address" text={url} />
        <P tone="hint">This install is set to need no sign-in, so there is no token.</P>
      </View>
    );
  }
  const cmd = `claude mcp add --transport http memr ${url} --header "Authorization: Bearer ${token}"`;
  const json = JSON.stringify({ mcpServers: { memr: { type: "http", url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2);
  return (
    <View style={{ gap: 8 }}>
      <H>Connect an assistant</H>
      <P>Any app that speaks MCP over HTTP can read and write your notes here. Give it the address and send the access token as a bearer token.</P>
      <H>Address</H><Copy label="address" text={url} />
      <H>Access token</H><Copy label="access token" text={token} />
      <P tone="hint">Header to send: Authorization: Bearer &lt;token&gt;. The token is a secret: anyone who has it can read and change everything here. The same token is also shown by memrd token.</P>
      <H>Ready-made settings</H>
      <P tone="hint">A command-line client (Claude Code):</P><Copy label="command" text={cmd} />
      <P tone="hint">A client with a JSON settings file:</P><Copy label="JSON settings" text={json} />
      <P tone="hint">Most apps take just the address and the token, in whatever form their own "add a custom MCP server" screen asks. This address only works from machines that can reach this one: from another device, replace the host with a name or address that reaches this machine.</P>
    </View>
  );
}

// -- memr.io connection --------------------------------------------------------------------------------------------------------------
export function MemrioTab() {
  const t = useTheme();
  const [v, setV] = useState<ConnectionView | null | undefined>(undefined);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [forget, setForget] = useState(false);
  const d = v ? describeConnection(v, Math.floor(Date.now() / 1000)) : null;
  useEffect(() => {
    let live = true;
    connectionView().then((x) => live && setV(x)).catch((e) => live && setProblem(`Couldn't read the connection: ${msg(e)}`));
    return () => { live = false; };
  }, []);
  // While a code waits for approval at memr.io, follow it.
  useEffect(() => {
    if (!d?.waiting) return;
    const id = setInterval(() => void connectionView().then((x) => x && setV(x)).catch(() => {}), 3000);
    return () => clearInterval(id);
  }, [d?.waiting]);
  const run = async (f: () => Promise<ConnectionView>, localOnly = false) => {
    setBusy(true); setProblem("");
    try { setV(await f()); setForget(false); }
    catch (e) { setProblem(msg(e)); if (!localOnly) setForget(true); }
    setBusy(false);
  };
  const pendingUrl = (() => {
    try { const u = new URL(v?.pending?.url ?? ""); return u.protocol === "https:" || u.protocol === "http:" ? u.href : ""; } catch { return ""; }
  })();
  return (
    <View style={{ gap: 8 }}>
      <H>memr.io</H>
      <Text role="status"><P>{v === undefined ? (problem ? "" : "Checking…") : v === null ? "This install cannot connect to memr.io." : d!.headline}</P></Text>
      {d?.details.map((x) => <P key={x}>{x}</P>)}
      {v && v.state !== "none" && v.state !== "invalid" && !v.tunnel
        ? <P><Text role="link" style={{ color: t.accent }} onPress={() => void Linking.openURL("https://memr.io/app/?settings=installs")}>Get the self-hosted plan on memr.io</Text> ($4 a month).</P> : null}
      {v?.pending && d?.waiting ? (
        <View style={{ gap: 4 }}>
          <P>Open {pendingUrl ? <Text role="link" style={{ color: t.accent }} onPress={() => void Linking.openURL(pendingUrl)}>this page on memr.io</Text> : "memr.io/activate"}, sign in, and confirm this code:</P>
          <Cmd text={v.pending.user_code} />
        </View>
      ) : null}
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        {d?.canConnect ? <Btn text="Connect to memr.io" onPress={() => void run(startConnecting)} disabled={busy} /> : null}
        {d?.canDisconnect ? <Btn text="Disconnect" onPress={async () => {
          if (await confirm("Disconnect this install from memr.io? Your notes stay here. Claude can no longer reach it through memr.io until you connect again.", "Disconnect")) void run(() => disconnect(false));
        }} disabled={busy} /> : null}
        {forget ? <Btn text="Forget the license here only" onPress={() => void run(() => disconnect(true), true)} disabled={busy} /> : null}
      </View>
      <Result text={problem || (v?.error && v.state !== "invalid" ? v.error : "")} error />
      <P tone="hint">The connection is optional: this install keeps all your notes on your own machine and works fully without it. Connecting lets memr.io check that this install belongs to your account; with the self-hosted plan it also lets Claude reach this install from anywhere. Nothing you have written is sent to memr.io to connect.</P>
    </View>
  );
}

// -- about: version, name, updates -------------------------------------------------------------------------------------------------
function InstallName() {
  const qc = useQueryClient();
  const [v, setV] = useState("");
  const [out, setOut] = useState<{ text: string; ok: boolean }>({ text: "", ok: true });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void fetch(`${origin()}/api/config`, { cache: "no-store" }).then((r) => r.json()).then((c) => setV((now) => now || (typeof c.name === "string" ? c.name : ""))).catch(() => {});
  }, []);
  const save = async () => {
    setBusy(true); setOut({ text: "", ok: true });
    try {
      const name = await setInstallName(v);
      setV(name ?? "");
      setBrand(name);
      setOut({ text: name ? "Saved." : "Saved: the app is called memr again.", ok: true });
      await qc.invalidateQueries({ queryKey: ["config"] });
    } catch (e) { setOut({ text: msg(e), ok: false }); }
    setBusy(false);
  };
  return (
    <View role="form" aria-label="Name of this install" style={{ gap: 4 }}>
      <Input label="Name of this install" value={v} onChangeText={setV} onSubmitEditing={() => void save()} maxLength={MAX_NAME} placeholder="memr" />
      <P tone="hint">Shown as the app's title, in the header and on the browser tab. Leave it empty for "memr".</P>
      <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}><Btn text="Save name" onPress={() => void save()} disabled={busy} /><Result text={out.text} error={!out.ok} /></View>
    </View>
  );
}

function Steps({ stage }: { stage: UpgradeStage }) {
  const t = useTheme();
  return (
    <View role="list" aria-label="Upgrade steps" style={{ gap: 2 }}>
      {upgradeSteps(stage).map((s) => (
        <Text role="listitem" key={s.label} style={{ color: s.state === "todo" ? t.muted : t.ink, fontWeight: s.state === "active" ? "600" : "400" }}>
          {s.state === "done" ? "✓" : s.state === "active" ? "…" : "·"} {s.label}
        </Text>
      ))}
    </View>
  );
}

/** Sign out of this browser, where the install has sign-in (memrd says so in /api/config; with MEMR_AUTH=none it has none). */
function SignOut() {
  const out = ext().signOut;
  if (!out || caps().sign_in !== true) return null;
  return (
    <View style={{ gap: 4 }}>
      <H>This browser</H>
      <P tone="hint">Signed in to this install. Signing out ends this browser's session; your notes stay as they are.</P>
      <View style={{ alignSelf: "flex-start" }}><Btn text="Sign out" onPress={() => void out()} /></View>
    </View>
  );
}

export function AboutTab() {
  const ver = useQuery({ queryKey: ["about"], queryFn: about });
  const [v, setV] = useState<UpdatesView | null>(null);
  const [headline, setHeadline] = useState("Looking…");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<UpgradeStage | null>(null);
  const before = useRef<string | null>(null);
  const d = v ? describeUpdates(v, Math.floor(Date.now() / 1000)) : null;
  const paint = (x: UpdatesView) => {
    setV(x);
    const dd = describeUpdates(x, Math.floor(Date.now() / 1000));
    setHeadline(dd.headline);
    setProblem(dd.problem);
    setStage(dd.busy ? "installing" : null);
  };
  useEffect(() => {
    updatesView().then((x) => { before.current = x.current; paint(x); }).catch((e) => setHeadline(`Couldn't read the update status: ${msg(e)}`));
  }, []);
  // While an upgrade runs, follow it: the service restarts, and the page reloads once it is back on the new version.
  useEffect(() => {
    if (!d?.busy && stage !== "restarting") return;
    const id = setInterval(async () => {
      try {
        const x = await updatesView();
        if (before.current !== null && x.current !== before.current) {
          setHeadline(`Upgraded to ${x.current}.`); setStage("reloading");
          clearInterval(id);
          setTimeout(() => (globalThis as { location?: { reload(): void } }).location?.reload(), 1200);
          return;
        }
        paint(x);
      } catch { setHeadline("Restarting…"); setStage("restarting"); }
    }, 3000);
    return () => clearInterval(id);
  }, [d?.busy, stage]);
  const act = async (f: () => Promise<UpdatesView>) => {
    setBusy(true); setProblem("");
    try { paint(await f()); } catch (e) { setProblem(msg(e)); }
    setBusy(false);
  };
  return (
    <View style={{ gap: 8 }}>
      <H>memr self-hosted</H>
      <P>Version <Text style={{ fontWeight: "600" }}>{ver.data?.version ?? (ver.isPending ? "…" : "unknown")}</Text></P>
      <InstallName />
      <SignOut />
      <H>Updates</H>
      <Text role="status"><P>{headline}</P></Text>
      {d ? <P tone="hint">{[d.checked, d.versions, d.failure, d.byHand].filter(Boolean).join(" ")}</P> : null}
      {v && d?.composeOld ? (
        <View style={{ gap: 6 }}>
          <P>{d.composeOld}</P>
          <P tone="hint">To replace it with this version's, run this in its folder. The old one is kept as compose.yaml.bak: copy over anything you had changed in it.</P>
          <Cmd text={refreshComposeCommand(v.current)} />
        </View>
      ) : null}
      {stage ? <Steps stage={stage} /> : null}
      <Result text={problem} error />
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <Btn text="Check now" onPress={() => { setHeadline("Checking…"); void act(checkNow); }} disabled={busy || !!d?.busy} />
        {d?.canUpgrade ? <Btn text="Upgrade now" tone="primary" onPress={() => { setStage("installing"); void act(upgradeNow); }} disabled={busy} /> : null}
      </View>
      {v ? (
        <>
          <CheckField label="Upgrade automatically" value={v.auto} onChange={(on) => void act(() => setAutoUpgrade(on))} />
          <P tone="hint">{v.auto && !v.upgrader.available ? "On. It takes effect once the updater is running." : v.auto ? "On: a new version is installed as soon as it is found." : "Off: you press the button when you want a new version."}</P>
        </>
      ) : null}
      {v && !v.upgrader.available && !v.upgrader.busy ? (
        <View style={{ gap: 6 }}>
          {d?.noUpdater ? <P tone="hint">{d.noUpdater}</P> : null}
          <P tone="hint">Upgrade by hand. Installed from the published images (run it in the folder of your .env; it first moves any version pinned there, by an earlier upgrade, to the newest one):</P>
          <Cmd text={manualImagesCommand(v.latest)} />
          <P tone="hint">Running from a clone of the repository:</P>
          <Cmd text={MANUAL_COMMANDS.clone} />
          <P tone="hint">To let the app install new versions instead, get the current published compose file (it includes the updater) and start it. This keeps your .env and your data:</P>
          <Cmd text={ENABLE_UPDATER} />
        </View>
      ) : null}
      <H>How it works</H>
      <P tone="hint">About twice a day the service asks the public image registry (ghcr.io) which versions exist. That is a plain download of a list of version numbers: nothing about you or this install is sent, and the registry sees the address of this machine like any download. Your data lives in the database volume and is not touched by looking.</P>
      <P tone="hint">Installing is done by a separate updater container, the only one with access to Docker. It checks that the new image was signed by this project's release workflow, backs the database up, replaces the memr service, then the database image (the data is not touched) and the updater itself, and goes back to the old version if the new one does not start. Without the updater, nothing is installed unless you run the commands yourself.</P>
    </View>
  );
}
