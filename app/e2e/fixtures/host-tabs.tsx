// A deployment's own Settings tab, built into dist-mock (MEMR_HOST_TABS) so the tests see one, importing the app's pieces.
import type { HostTab } from "@memr/app/host/tabs";
import { H, P } from "@memr/app/ui/settings/bits";
import { useState, type ReactNode } from "react";
import { Pressable, Text } from "react-native";

function Example() {
  return (<><H>From the deployment</H><P tone="hint">Built in at build time.</P></>);
}

export const hostTabs: HostTab[] = [
  { id: "example", label: "Example", Body: Example },
  // `when`: shown only when it says yes (an admin-only tab, say)
  { id: "shown", label: "Shown when asked", Body: Example, when: async () => true },
  { id: "hidden", label: "Hidden when asked", Body: Example, when: async () => false },
];

/** A gate before the app (HostGate), drawn only when a test asks for it (window.__mockInit.gate), so the other tests start
 *  straight in the app. */
export function HostGate({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(!(globalThis as { __mockInit?: { gate?: boolean } }).__mockInit?.gate);
  if (open) return <>{children}</>;
  return <Pressable role="button" onPress={() => setOpen(true)}><Text>Sign in (the deployment's gate)</Text></Pressable>;
}
