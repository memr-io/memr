// One tab of the phone app: a native stack around its first screen, for the system's header (on iOS the large title that shrinks as
// the list scrolls). The timeline's three views replace one another here, without a transition: they are the same place seen three ways.
import { Stack } from "expo-router";
import { TabRoot } from "../ui/PhoneScreen.native";
import { useTheme } from "../ui/theme";

export default function TabStack() {
  const t = useTheme();
  return (
    <TabRoot.Provider value>
      <Stack screenOptions={{
        title: "", animation: "none", headerShadowVisible: false, headerTintColor: t.accent, headerStyle: { backgroundColor: t.page },
        headerLargeTitleEnabled: true, headerLargeTitleShadowVisible: false, headerLargeStyle: { backgroundColor: t.page },
        headerTitleStyle: { color: t.ink }, headerLargeTitleStyle: { color: t.ink }, contentStyle: { backgroundColor: t.page },
      }} />
    </TabRoot.Provider>
  );
}
