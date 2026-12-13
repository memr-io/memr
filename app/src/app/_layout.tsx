import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Slot } from "expo-router";
import { Fragment, useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import * as hostModule from "@memr/host-tabs";
import { startHost } from "../core/host";
import { useLiveUpdates } from "../core/live";
import { installable } from "../core/pwa";
import { Shell } from "../ui/Shell";

installable();

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1 } } });

/** The deployment's gate (host/tabs.ts), when its module has one. */
const Gate = (hostModule as { HostGate?: typeof hostModule.HostGate }).HostGate ?? Fragment;

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <Gate><App /></Gate>
    </SafeAreaProvider>
  );
}

function App() {
  const [ready, setReady] = useState(false);
  useEffect(() => { void startHost().then(() => setReady(true)); }, []);
  if (!ready) return <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}><ActivityIndicator /></View>;
  return (
    <QueryClientProvider client={queryClient}>
      <Live />
      <Shell><Slot /></Shell>
    </QueryClientProvider>
  );
}

/** Live updates need the query client, so they start inside its provider. */
function Live() {
  useLiveUpdates();
  return null;
}
