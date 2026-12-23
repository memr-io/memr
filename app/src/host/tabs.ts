// Settings tabs a deployment builds into the app (none here). A build that sets MEMR_HOST_TABS to a module of its own gets
// that module instead (metro.config.js): it exports `hostTabs` the same way and may import the app's own modules as
// "@memr/app/<path under src>", so its screens share the app's React, theme and pieces.
import type { ComponentType, ReactNode } from "react";

export interface HostTab {
  id: string;
  label: string;
  Body: ComponentType;
  /** Show the tab only when this resolves true (asked once a session, e.g. "is this person an admin?"); no `when`: always shown. */
  when?: () => Promise<boolean>;
  /** The phone app's version of the section, where it has one: a whole screen with its own header, which opens the rest of its pages as
   *  /section/<id>?… and its sheets as /section-sheet/<id>?…, both drawn by these two. */
  Page?: ComponentType;
  Sheet?: ComponentType;
}

export const hostTabs: HostTab[] = [];

/** What comes before the app, where the deployment needs it: on a phone there is no page of its own to sign in on and set
 *  `globalThis.__memrHost` (core/embedded.ts) before the app starts, so the deployment's module may export a gate that does
 *  both and then draws its children (the app). It is drawn inside the safe-area provider, before the host is started. None:
 *  the app starts at once. */
export const HostGate: ComponentType<{ children: ReactNode }> | undefined = undefined;
