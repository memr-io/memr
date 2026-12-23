// What a self-hosted install says about itself: its version, whether a newer one exists (the service looks by itself, about
// twice a day) and how to install it (the updater container, when there is one; else the commands to run by hand).

/** One finished upgrade, as the updater reported it. */
export interface UpgradeResult { result: "done" | "failed" | "rolled_back" | string; version: string; message: string; at: number }

/** What `GET /api/updates` answers. */
export interface UpdatesView {
  current: string;
  latest: string | null;
  update_available: boolean;
  /** The database image or the updater runs an older version than the service: "Upgrade now" brings them along. */
  stack_behind?: boolean;
  /** What each part of the install runs (null: not known, for example no updater). */
  versions?: { service: string; updater: string | null; database: string | null };
  /** Unix seconds of the last successful look, if any. */
  checked_at: number | null;
  check_error: string | null;
  /** "Upgrade automatically". */
  auto: boolean;
  upgrader: {
    /** The compose file shares a directory with an updater service (an install from before that has none). */
    configured: boolean;
    /** The updater is running and reachable. */
    available: boolean;
    /** An upgrade is waiting for the updater, or running. */
    busy: boolean;
    /** Why a running updater cannot work (no Docker socket, ...). */
    problem?: string | null;
    /** Settings the release's compose file has and this install's lacks, comma separated (null: none, or not known). */
    compose_missing?: string | null;
    last: UpgradeResult | null;
  };
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    cache: "no-store",
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const b = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((b.problems ?? [res.statusText]).join("; "));
  return b as T;
}

export const updatesView = (): Promise<UpdatesView> => call("GET", "/api/updates");
/** The "Check now" button: ask the registry again, right away. */
export const checkNow = (): Promise<UpdatesView> => call("POST", "/api/updates/check");
export const setAutoUpgrade = (auto: boolean): Promise<UpdatesView> => call("PUT", "/api/updates/settings", { auto });
/** The "Upgrade now" button: ask the updater to install the newest release. */
export const upgradeNow = (): Promise<UpdatesView> => call("POST", "/api/updates/upgrade");

/** The commands that upgrade by hand, for an install without the updater. */
export const MANUAL_COMMANDS = {
  images: "docker compose pull && docker compose up -d",
  clone: "git pull && docker compose up -d --build",
};
/**
 * The hand upgrade for an install from the published images. Upgrades made by the updater pin the version in .env
 * (MEMR_APP_VERSION, MEMR_VERSION), so a plain pull would fetch the pinned version again: with the newest version known,
 * the command first moves any such pin to it (lines that are not there are left alone). Only a plain x.y.z goes into the
 * command, whatever the registry answered.
 */
export function manualImagesCommand(latest: string | null): string {
  if (!latest || !/^\d+\.\d+\.\d+$/.test(latest)) return MANUAL_COMMANDS.images;
  return `sed -i.bak -E 's/^(MEMR_(APP_)?VERSION)=.*/\\1=${latest}/' .env && ${MANUAL_COMMANDS.images}`;
}

/** How to get the updater on an install that has none (its compose file is older) or whose updater is stopped. */
export const ENABLE_UPDATER = "docker run --rm ghcr.io/memr-io/memrd compose > compose.yaml && docker compose up -d";

/**
 * Replaces an old compose file with the one the running version came with (from the image already here, so nothing unchecked is
 * fetched), keeping the old one beside it.
 */
export const refreshComposeCommand = (current: string): string =>
  `cp compose.yaml compose.yaml.bak && docker run --rm ghcr.io/memr-io/memrd${/^\d+\.\d+\.\d+$/.test(current) ? `:${current}` : ""} compose > compose.new && mv compose.new compose.yaml && docker compose up -d`;

const ago = (secs: number): string => {
  if (secs < 90) return "just now";
  if (secs < 5400) return `${Math.round(secs / 60)} minutes ago`;
  if (secs < 36 * 3600) return `${Math.round(secs / 3600)} hours ago`;
  return `${Math.round(secs / 86400)} days ago`;
};

/** What the Updates section says and offers, from what the service reported (pure, so it can be tested). */
export function describeUpdates(v: UpdatesView, nowSecs: number) {
  const up = v.upgrader;
  const behind = !!v.stack_behind;
  const target = v.update_available ? (v.latest ?? "") : v.current;
  const failed = up.last && up.last.version === target && up.last.result !== "done" ? up.last : null;
  const vs = v.versions;
  const stale = vs
    ? [vs.updater && vs.updater !== vs.service ? `the updater (${vs.updater})` : "", vs.database && vs.database !== vs.service ? `the database image (${vs.database})` : ""].filter(Boolean)
    : [];
  let headline: string;
  if (up.busy) headline = `Upgrading to ${v.update_available ? (v.latest ?? "the new version") : v.current}. This page reloads when it is done.`;
  else if (v.update_available) headline = `Version ${v.latest} is available (you have ${v.current}).`;
  else if (behind) headline = `The service is up to date (${v.current}), but ${stale.join(" and ") || "part of the install"} still run${stale.length === 1 ? "s" : ""} an older version.`;
  else if (v.latest) headline = `You're up to date (${v.current}).`;
  else if (v.check_error) headline = v.check_error;
  else headline = "Looking for new versions…";
  return {
    headline,
    checked: v.checked_at ? `Last checked ${ago(Math.max(0, nowSecs - v.checked_at))}.` : "",
    /** The last try at this version did not work: say what happened. */
    failure: failed ? (failed.result === "rolled_back" ? `The last try went back: ${failed.message}` : `The last try did not work: ${failed.message}`) : "",
    /** The latest look failed (shown beside an earlier result). */
    problem: v.latest && v.check_error ? v.check_error : "",
    canUpgrade: (v.update_available || behind) && up.available && !up.busy,
    /** A newer version, and nobody to install it: show the commands. */
    manual: v.update_available && !up.available && !up.busy,
    /** The install is behind and an updater that predates this feature could not catch it up: do it once by hand. */
    byHand: behind && failed ? `An updater from before 0.1.16 cannot update itself. Once, by hand: set MEMR_VERSION=${v.current} in .env (a line MEMR_VERSION=${v.current}), then run docker compose up -d. After that it keeps up on its own.` : "",
    /** One line with what each part runs, when the updater reported it. */
    versions: vs ? `Service ${vs.service}, database image ${vs.database ?? "unknown"}, updater ${vs.updater && vs.updater !== "unknown" ? vs.updater : "unknown"}.` : "",
    /** The compose file is older than the version running: upgrades replace images, never that file. */
    composeOld: up.compose_missing
      ? `Your compose.yaml is from an older version. Upgrades don't change that file, and it doesn't have: ${up.compose_missing}. What those settings do won't work until they are in it.`
      : "",
    /** Why there is nobody to install it. */
    noUpdater: up.available
      ? ""
      : up.problem
        ? `The updater is running but cannot work: ${up.problem}.`
        : up.configured
          ? "The updater is not running."
          : "This install has no updater (its compose file is older, or it runs from a clone).",
    busy: up.busy,
  };
}

/** Where a running upgrade is, as the page can see it: the updater works while the service still answers, the service
 * stops answering while it is replaced, and it comes back on the new version. */
export type UpgradeStage = "installing" | "restarting" | "reloading";

const STEPS: { stage: UpgradeStage; label: string }[] = [
  { stage: "installing", label: "Checking the new version's signature and backing up the database" },
  { stage: "restarting", label: "Restarting on the new version" },
  { stage: "reloading", label: "Done. Reloading the page" },
];

/** The steps of an upgrade, each done, running or still to come (pure, so it can be tested). */
export function upgradeSteps(stage: UpgradeStage): { label: string; state: "done" | "active" | "todo" }[] {
  const at = STEPS.findIndex((s) => s.stage === stage);
  return STEPS.map((s, i) => ({ label: s.label, state: i < at ? "done" : i === at ? "active" : "todo" }));
}

/** What this install is: its version (from the service's /api/config). */
export const about = (): Promise<{ version: string | null }> =>
  fetch("/api/config").then((r) => r.json()).then((c) => ({ version: typeof c.version === "string" ? c.version : null })).catch(() => ({ version: null }));

/** The bearer token MCP clients send (signed in only). `null` when this install has none to show (it needs no sign-in). */
export async function connectToken(): Promise<string | null> {
  const res = await fetch("/api/connect", { cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(res.statusText || `error ${res.status}`);
  const b = await res.json();
  return typeof b.token === "string" ? b.token : null;
}
