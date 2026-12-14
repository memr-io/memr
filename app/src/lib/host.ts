// The seam between the app and whatever runs it. The app (everything else in this package) knows nothing about where its data
// lives or who the person is: a host hands it a data client (`Api`), says what it can do (`Capabilities`) and may plug extra
// pieces in (`Extensions`). The self-hosted build passes the client for memrd's same-origin /api (core/selfhost.ts); a hosted
// deployment passes its own client and extensions (a namespace switcher, live updates of its own) from its page
// (core/embedded.ts), and its own Settings tabs at build time (host/tabs.ts).
import type { Api } from "./api.js";

/** What this deployment offers; the service answers `GET /api/config` with it (memrd: `selfhost_capabilities`). */
export interface Capabilities {
  /** "selfhost": one person, one namespace, activated through memr.io. "cloud": the hosted service. */
  mode: "selfhost" | "cloud" | (string & {});
  /** This build's version, shown in the header and under Settings > About (self-hosted). */
  version?: string | null;
  /** A browser signs in here (self-hosted with a password): Settings > About offers Sign out. */
  sign_in?: boolean;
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

export type LiveState = "live" | "down";
/** Live updates: the service says something changed. Default is `EventSource("/api/stream")`. */
export type Watch = (onChange: () => void, onState: (s: LiveState) => void) => void;

export interface Extensions {
  /** Replace the default live-update source. */
  watch?: Watch;
  /** Drop any cache the client keeps between reads (called when the app wants everything re-read). */
  invalidate?: () => void;
  /** Header "Sign out". Without it the button is not wired (the host's page owns it). */
  signOut?(): void | Promise<void>;
  /** A line above the lane manager saying whose lanes these are (hosted: the namespace being viewed). */
  laneScope?(): Promise<string | null>;
  /** Several namespaces to switch between (hosted): the new app's header shows a switcher when this is given. */
  namespaces?: NamespaceSwitch;
  /** Places outside the app the deployment links to from its navigation (memr.io: its blog), after the app's own views.
   *  `href` is a full address; it opens in place on the web and in the browser on a phone. */
  links?: { label: string; href: string }[];
  /** The full address of the deployment's diagram page (the app's public/diagram.html), which draws ```mermaid blocks. Only
   *  a phone needs it (the web uses the page next to the app); without it a phone shows the diagram's text. */
  diagramPage?: string;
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
