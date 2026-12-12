// Placeholder home: proves the data path (host seam, memrd client, TanStack Query) end to end. Step 2 replaces it with the shell.
import { useQuery } from "@tanstack/react-query";
import { StyleSheet, Text, View } from "react-native";
import { api, caps } from "../core/shared";

export default function Home() {
  const manifest = useQuery({ queryKey: ["manifest"], queryFn: () => api.manifest() });
  const c = caps();
  return (
    <View style={styles.page}>
      <Text style={styles.title}>{c.name || "memr"}</Text>
      <Text style={styles.muted}>The new app (work in progress){c.version ? ` · v${c.version}` : ""}</Text>
      {manifest.isPending && <Text>Loading…</Text>}
      {manifest.error && <Text style={styles.error}>{String(manifest.error.message)}</Text>}
      {manifest.data && (
        <Text testID="counts">
          {manifest.data.counts.events} events · {manifest.data.counts.entities} notes
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, padding: 24, gap: 8 },
  title: { fontSize: 24, fontWeight: "600" },
  muted: { opacity: 0.6 },
  error: { color: "#b00020" },
});
