import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Slot } from "expo-router";
import { useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { startSelfHost } from "../core/selfhost";
import { Shell } from "../ui/Shell";

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1 } } });

export default function RootLayout() {
  const [ready, setReady] = useState(false);
  useEffect(() => { void startSelfHost().then(() => setReady(true)); }, []);
  if (!ready) return <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}><ActivityIndicator /></View>;
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <Shell><Slot /></Shell>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
