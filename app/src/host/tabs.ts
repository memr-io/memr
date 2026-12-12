// Settings tabs a deployment builds into the app (none here). A build that sets MEMR_HOST_TABS to a module of its own gets
// that module instead (metro.config.js): it exports `hostTabs` the same way and may import the app's own modules as
// "@memr/app/<path under src>", so its screens share the app's React, theme and pieces.
import type { ComponentType } from "react";

export interface HostTab {
  id: string;
  label: string;
  Body: ComponentType;
  /** Show the tab only when this resolves true (asked once a session, e.g. "is this person an admin?"); no `when`: always shown. */
  when?: () => Promise<boolean>;
}

export const hostTabs: HostTab[] = [];
