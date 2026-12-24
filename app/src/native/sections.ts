// The sections of Settings that are memr's own and have pages made for the phone, beside those a deployment brings (HostTab.Page and .Sheet).
import type { ComponentType } from "react";
import { settingsTabs, useHostTabs } from "../app/settings";
import { LanesPage, LanesSheet } from "./Lanes";
import { UsagePage } from "./Usage";

const OWN: Record<string, { Page?: ComponentType; Sheet?: ComponentType }> = { lanes: { Page: LanesPage, Sheet: LanesSheet }, usage: { Page: UsagePage } };

/** One section of Settings, with its pages for the phone; undefined when this deployment has no such section. */
export function useSectionTab(id: string) {
  const tab = settingsTabs(useHostTabs()).find((x) => x.id === id);
  return tab && { ...tab, ...OWN[tab.id] };
}
