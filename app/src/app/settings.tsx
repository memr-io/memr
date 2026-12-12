// Settings, one tab at a time (?tab=): Lanes, Usage where the deployment reports it, a deployment's own tabs (src/host/tabs.ts), and on a self-hosted install Your data,
// Connect, memr.io and About. Old ?settings=<tab> links land here through fromLegacy.
import { useLocalSearchParams, useRouter } from "expo-router";
import { Text, View } from "react-native";
import { caps, ext, hasUsageReport } from "../core/shared";
import { Seg } from "../ui/bits";
import { Screen } from "../ui/Screen";
import { LanesTab } from "../ui/settings/Lanes";
import { AboutTab, ConnectTab, DataTab, MemrioTab } from "../ui/settings/SelfHost";
import { UsageTab } from "../ui/settings/Usage";
import { hostTabs } from "@memr/host-tabs";
import { size, useTheme } from "../ui/theme";

type Tab = { id: string; label: string; Body: React.ComponentType };

export function settingsTabs(): Tab[] {
  return [
    { id: "lanes", label: "Lanes", Body: LanesTab },
    ...(hasUsageReport() ? [{ id: "usage", label: "Usage", Body: UsageTab }] : []),
    ...hostTabs,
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
  const tabs = settingsTabs();
  const more = ext().moreSettings;
  const t = useTheme();
  const cur = tabs.find((x) => x.id === tab) ?? tabs[0];
  return (
    <Screen title="Settings">
      <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
        <Seg label="Settings" value={cur.id} options={tabs.map((x): [string, string] => [x.id, x.label])} onChange={(id) => router.setParams({ tab: id === tabs[0].id ? undefined : id })} />
      </View>
      {more ? <Text style={{ color: t.muted, fontSize: size.small }}>{more.text} <Text role="link" {...({ href: more.href } as object)} style={{ color: t.accent }} onPress={() => globalThis.location?.assign(more.href)}>Open them</Text></Text> : null}
      <cur.Body key={cur.id} />
    </Screen>
  );
}
