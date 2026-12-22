// The phone app's Settings: its sections as a list, each opening as a page of its own (SettingsSection), then the deployment's links.
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { settingsTabs, useHostTabs } from "../app/settings";
import { ext } from "../core/shared";
import { Chevron, OutIcon } from "../ui/icons";
import { touch } from "../ui/phone";
import { Screen } from "../ui/Screen";
import { size, useTheme } from "../ui/theme";

export default function SettingsList() {
  const t = useTheme();
  const router = useRouter();
  const { tab } = useLocalSearchParams<{ tab?: string }>();
  const tabs = settingsTabs(useHostTabs());
  // an address that names a section (a link into the app) opens it
  if (tab) return <Redirect href={`/section/${encodeURIComponent(tab)}` as never} />;
  const links = ext().links ?? [];
  const row = (key: string, label: string, out: boolean, last: boolean, open: () => void) => (
    <Pressable key={key} role="link" onPress={open} style={({ pressed }) => [styles.row, { backgroundColor: pressed ? t.pageAlt : "transparent" }]}>
      <View style={[styles.in, { borderBottomColor: t.grid, borderBottomWidth: last ? 0 : StyleSheet.hairlineWidth }]}>
        <Text style={{ flex: 1, color: t.ink, fontSize: size.body }}>{label}</Text>
        {out ? <OutIcon size={18} color={t.muted} /> : <Chevron size={18} color={t.muted} />}
      </View>
    </Pressable>
  );
  return (
    <Screen title="Settings">
      <View role="list" style={[styles.group, { backgroundColor: t.surface }]}>
        {tabs.map((x, i) => row(x.id, x.label, false, i === tabs.length - 1, () => router.push(`/section/${x.id}` as never)))}
      </View>
      {links.length ? (
        <View role="list" style={[styles.group, { backgroundColor: t.surface }]}>
          {links.map((x, i) => row(x.href, x.label, true, i === links.length - 1, () => void Linking.openURL(x.href)))}
        </View>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  group: { borderRadius: 12, borderCurve: "continuous", overflow: "hidden", marginTop: 4 },
  row: { paddingLeft: touch.pad },
  in: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 50, paddingRight: 14 },
});
