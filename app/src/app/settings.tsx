// Settings, one tab at a time (?tab=): Lanes, Usage where the deployment reports it, a deployment's own tabs (src/host/tabs.ts), and on a self-hosted install Your data,
// Connect, memr.io and About. Old ?settings=<tab> links land here through fromLegacy.
import { useQueries } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { View } from "react-native";
import { caps, hasUsageReport } from "../core/shared";
import { Chip } from "../ui/bits";
import { Screen } from "../ui/Screen";
import { LanesTab } from "../ui/settings/Lanes";
import { AboutTab, ConnectTab, DataTab, MemrioTab } from "../ui/settings/SelfHost";
import { UsageTab } from "../ui/settings/Usage";
import { hostTabs } from "@memr/host-tabs";

type Tab = { id: string; label: string; Body: React.ComponentType };

/** The deployment's tabs that are shown: those with no `when`, and those whose `when` said yes (asked once, then kept). */
function useHostTabs(): Tab[] {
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
  const tabs = settingsTabs(useHostTabs());
  const cur = tabs.find((x) => x.id === tab) ?? tabs[0];
  return (
    <Screen title="Settings">
      {/* chips that wrap, not one segmented bar: a phone (and memr.io, with nine tabs) has no room for them in a row */}
      <View role="group" aria-label="Settings" style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {tabs.map((x) => <Chip key={x.id} text={x.label} on={x.id === cur.id} onPress={() => router.setParams({ tab: x.id === tabs[0].id ? undefined : x.id })} />)}
      </View>
      <cur.Body key={cur.id} />
    </Screen>
  );
}
