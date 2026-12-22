// The phone app's tab bar over its five views. Each view is a native stack of one (TabStack), for the system's header; what is opened
// from it goes over the tabs (Root). A tap on the tab one is in goes back to the top of its list.
import { Tabs } from "expo-router/tabs";
import { StyleSheet } from "react-native";
import { TABS } from "../core/routes";
import { TabIcon } from "../ui/icons";
import { useTheme } from "../ui/theme";

export default function PhoneTabs() {
  const t = useTheme();
  return (
    <Tabs backBehavior="initialRoute" screenOptions={{
      headerShown: false,
      tabBarHideOnKeyboard: true,
      tabBarActiveTintColor: t.accent, tabBarInactiveTintColor: t.muted,
      tabBarStyle: { backgroundColor: t.surface, borderTopColor: t.grid, borderTopWidth: StyleSheet.hairlineWidth, elevation: 0 },
      tabBarLabelStyle: { fontSize: 11, fontWeight: "500" },
      sceneStyle: { backgroundColor: t.page },
    }}>
      {TABS.map((x) => <Tabs.Screen key={x.tab} name={x.route} options={{ title: x.label, tabBarIcon: ({ color }) => <TabIcon tab={x.tab} size={23} color={String(color)} /> }} />)}
      {/* old addresses, which only redirect */}
      {["index", "people", "pages/index"].map((name) => <Tabs.Screen key={name} name={name} options={{ href: null }} />)}
    </Tabs>
  );
}
