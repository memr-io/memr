// Settings, one section at a time (?tab=): Lanes, Usage where the deployment reports it, a deployment's own tabs (src/host/tabs.ts), and on a self-hosted install Your data,
// Connect, memr.io and About. Old ?settings=<tab> links land here through fromLegacy.
import { useQueries } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { caps, hasUsageReport } from "../core/shared";
import { Choice } from "../ui/form";
import { useWide } from "../ui/layout";
import { Screen } from "../ui/Screen";
import { LanesTab } from "../ui/settings/Lanes";
import { AboutTab, ConnectTab, DataTab, MemrioTab } from "../ui/settings/SelfHost";
import { UsageTab } from "../ui/settings/Usage";
import { size, useTheme } from "../ui/theme";
import { hostTabs } from "@memr/host-tabs";

type Tab = { id: string; label: string; Body: React.ComponentType; Page?: React.ComponentType; Sheet?: React.ComponentType };

/** The deployment's tabs that are shown: those with no `when`, and those whose `when` said yes (asked once, then kept). */
export function useHostTabs(): Tab[] {
  const asked = useQueries({
    queries: hostTabs.map((x) => ({ queryKey: ["host-tab-when", x.id], queryFn: () => (x.when ? x.when().catch(() => false) : true), staleTime: Infinity })),
  });
  return hostTabs.filter((x, i) => !x.when || asked[i]?.data === true);
}

export function settingsTabs(host: Tab[] = hostTabs): Tab[] {
  return [
    { id: "lanes", label: "Lanes", Body: LanesTab },
    ...(hasUsageReport() ? [{ id: "usage", label: "Usage", Body: UsageTab }] : []),
    ...host,
    ...(caps().mode === "selfhost" ? [
      { id: "data", label: "Your data", Body: DataTab },
      { id: "connect", label: "Connect", Body: ConnectTab },
      { id: "memrio", label: "memr.io", Body: MemrioTab },
      { id: "about", label: "About", Body: AboutTab },
    ] : []),
  ];
}

export default function Settings() {
  const { tab } = useLocalSearchParams<{ tab?: string }>();
  const router = useRouter();
  const wide = useWide();
  const tabs = settingsTabs(useHostTabs());
  const cur = tabs.find((x) => x.id === tab) ?? tabs[0];
  const go = (id: string) => router.setParams({ tab: id === tabs[0].id ? undefined : id });
  // Wide screens list the sections down the side, as system settings do; a phone picks one from a menu above it.
  return (
    <Screen title="Settings">
      <View style={wide ? styles.split : styles.stack}>
        {wide ? <Sections tabs={tabs} cur={cur.id} onPick={go} />
          : <Choice label="Settings section" value={cur.id} options={tabs.map((x) => [x.id, x.label] as [string, string])} onChange={go} />}
        <View style={styles.body}><cur.Body key={cur.id} /></View>
      </View>
    </Screen>
  );
}

function Sections({ tabs, cur, onPick }: { tabs: Tab[]; cur: string; onPick: (id: string) => void }) {
  const t = useTheme();
  return (
    <View role="group" aria-label="Settings" style={[styles.sections, { borderRightColor: t.grid }]}>
      {tabs.map((x) => {
        const on = x.id === cur;
        return (
          <Pressable key={x.id} role="button" aria-current={on ? "page" : undefined} onPress={() => onPick(x.id)}
            style={[styles.section, { borderLeftColor: on ? t.accent : "transparent" }]}>
            <Text style={{ color: on ? t.ink : t.ink2, fontSize: size.body, fontWeight: on ? "600" : "400" }}>{x.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  split: { flexDirection: "row", gap: 24, alignItems: "flex-start" },
  stack: { gap: 12 },
  body: { flex: 1, gap: 8, minWidth: 0 },
  sections: { width: 160, borderRightWidth: StyleSheet.hairlineWidth, paddingVertical: 2 },
  section: { borderLeftWidth: 2, paddingHorizontal: 12, paddingVertical: 6 },
});
