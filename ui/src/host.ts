// The seam between the app and whatever runs it. The app (everything else in this package) knows nothing about where its data
// lives or who the person is: a host hands it a data client (`Api`), says what it can do (`Capabilities`) and may plug extra
// pieces in (`Extensions`). The self-hosted service passes the client for memrd's same-origin /api (`entry.ts`); a hosted
// deployment passes its own client and extensions (more Settings tabs, a namespace switcher, live updates of its own) and
// reuses every other line of the app. Nothing here is decided at build time.
import type { Api } from "./api.js";

/** What this deployment offers; the service answers `GET /api/config` with it (memrd: `selfhost_capabilities`). */
export interface Capabilities {
  /** "selfhost": one person, one namespace, activated through memr.io. "cloud": the hosted service. */
  mode: "selfhost" | "cloud" | (string & {});
  /** This build's version, shown in the header and under Settings > About (self-hosted). */
  version?: string | null;
  /** The install's own name, shown as the app's title (self-hosted; null or absent: "memr"). Set under Settings > About. */
  name?: string | null;
  /** Entries can have a picture (the client implements `pictureUrl`, `setPicture` and `removePicture`). */
  pictures?: boolean;
  /** Billing, a namespace switcher and an admin area exist (cloud extensions use these; the core only reads `mode`). */
  billing?: boolean;
  namespaces_ui?: boolean;
  admin?: boolean;
  /** The header's Tasks | Timeline switch: "mode" opens the Timeline (the graph, with a way back); "section" shows a list of events inside Tasks. Default "mode". */
  view_switch?: "mode" | "section";
  /** Recent changes has Undo buttons (the client implements `revert`). Default true. */
  undo?: boolean;
  /** Settings has a Usage tab (the client's service answers `GET /api/usage`). */
  usage_report?: boolean;
  /** A person may delete any lane that has no events, built-in ones included (otherwise built-in lanes can only be hidden). */
  builtin_lanes_deletable?: boolean;
}

/** What a Settings tab gets to work with. */
export interface SettingsContext {
  /** Show a line under a form: `ok` = confirmation, otherwise an error. */
  note(pane: HTMLElement, text: string, ok?: boolean): void;
  /** Close the dialog. */
  close(): void;
}

/** One tab of the Settings dialog. The core brings Lanes and (self-hosted) About; a host adds the rest. */
export interface SettingsTab {
  id: string;
  label: string;
  /** Draw into `pane`. Called every time the tab is shown. `args` carries what the address asked for (`?settings=plan&checkout=success`). */
  render(pane: HTMLElement, ctx: SettingsContext, args: URLSearchParams): void | Promise<void>;
  /** Show this tab first when the address has `?invite=` (hosted: an invite link opens Spaces). */
  opensOn?(args: URLSearchParams): boolean;
}

export type LiveState = "live" | "down";
/** Live updates: the service says something changed. Default is `EventSource("/api/stream")`. */
export type Watch = (onChange: () => void, onState: (s: LiveState) => void) => void;

export interface Extensions {
  /** Extra Settings tabs, after the built-in ones. */
  settingsTabs?: SettingsTab[];
  /** Replace the default live-update source. */
  watch?: Watch;
  /** Drop any cache the client keeps between reads (called when the app wants everything re-read). */
  invalidate?: () => void;
  /** Once the first page has answered: switcher, plan lines, anything that must not compete with it. */
  ready?(app: AppHandle): void | Promise<void>;
  /** Header "Sign out". Without it the button is not wired (the host's page owns it). */
  signOut?(): void | Promise<void>;
  /** A line above the lane manager saying whose lanes these are (hosted: the namespace being viewed). */
  laneScope?(): Promise<string | null>;
  /** Settings that live elsewhere (hosted: account, spaces, billing in the old app): the new app's Settings links there. */
  moreSettings?: { text: string; href: string };
  /** Several namespaces to switch between (hosted): the new app's header shows a switcher when this is given. */
  namespaces?: NamespaceSwitch;
  /** Wraps a read-only plan: false when the person's plan does not allow them to keep life data (hides "Add"). */
  canKeepLifeData?(limits: { allowed_kinds?: string[] }): boolean;
}

/** The namespaces the person can switch between, and adding one where the plan allows. */
export interface NamespaceSwitch {
  /** Every namespace the person is in; `active` marks the one shown. */
  list(): Promise<{ id: string; name: string; active: boolean }[]>;
  /** Show this namespace from now on. */
  choose(id: string): Promise<void>;
  /** Whether another can be added, and a line saying how many the plan allows. */
  allowance?(): Promise<{ canAdd: boolean; note?: string } | null>;
  /** Add a namespace (it becomes the one shown). */
  create?(name: string): Promise<void>;
}

/** What an extension may do to the running app. */
export interface AppHandle {
  /** The status line at the bottom. */
  status(text: string, isError?: boolean): void;
  /** Let entries be made private (a namespace with several members). */
  setCanPrivate(on: boolean): void;
  /** Re-read what is on screen. */
  refresh(): Promise<void>;
  /** Open Settings, on a tab. */
  openSettings(tab?: string): void;
}

export interface Host {
  api: Api;
  caps: Capabilities;
  ext?: Extensions;
}

let current: Host | null = null;

/** Called once, before the app starts. */
export function configureHost(h: Host): void { current = h; }
export const host = (): Host => {
  if (!current) throw new Error("memr ui: configureHost() has not been called");
  return current;
};
export const caps = (): Capabilities => host().caps;
export const ext = (): Extensions => host().ext ?? {};

/** The data client, as a stable import: it forwards to whatever the host configured (so modules can `import { api }` at load time). */
export const api: Api = new Proxy({} as Api, {
  get: (_t, key: string) => (host().api as unknown as Record<string, unknown>)[key],
  has: (_t, key: string) => key in (host().api as object),
});
