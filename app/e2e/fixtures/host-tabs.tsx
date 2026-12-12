// A deployment's own Settings tab, built into dist-mock (MEMR_HOST_TABS) so the tests see one, importing the app's pieces.
import type { HostTab } from "@memr/app/host/tabs";
import { H, P } from "@memr/app/ui/settings/bits";

function Example() {
  return (<><H>From the deployment</H><P tone="hint">Built in at build time.</P></>);
}

export const hostTabs: HostTab[] = [
  { id: "example", label: "Example", Body: Example },
  // `when`: shown only when it says yes (an admin-only tab, say)
  { id: "shown", label: "Shown when asked", Body: Example, when: async () => true },
  { id: "hidden", label: "Hidden when asked", Body: Example, when: async () => false },
];
