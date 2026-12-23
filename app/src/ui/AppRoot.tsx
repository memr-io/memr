import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { enableScreens } from "react-native-screens";
import * as hostModule from "@memr/host-tabs";
import { startHost } from "../core/host";
import { useLiveUpdates } from "../core/live";
import { installable } from "../core/pwa";
import { focusRing } from "./focus";
import { useTheme } from "./theme";

installable();
focusRing();
// react-native-screens leaves itself off on the web, and then the tab navigator stacks every visited view under the current
// one, still visible to screen readers and in-page search. On, an inactive view is display: none.
enableScreens(true);

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1 } } });

/** The deployment's gate (host/tabs.ts), when its module has one. */
const Gate = (hostModule as { HostGate?: typeof hostModule.HostGate }).HostGate ?? Fragment;

/** What is around the app's frame, on every platform: the deployment's gate, its host started, the queries and live updates. */
export function AppRoot({ children }: { children: ReactNode }) {
  return (
    <SafeAreaProvider>
      <Gate><Started>{children}</Started></Gate>
    </SafeAreaProvider>
  );
}

function Started({ children }: { children: ReactNode }) {
  const t = useTheme();
  const [ready, setReady] = useState(false);
  useEffect(() => { void startHost().then(() => setReady(true)); }, []);
  if (!ready) return <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: t.page }}><ActivityIndicator color={t.accent} /></View>;
  return (
    <QueryClientProvider client={queryClient}>
      <Live />
      {children}
    </QueryClientProvider>
  );
}

/** Live updates need the query client, so they start inside its provider. */
function Live() {
  useLiveUpdates();
  return null;
}
