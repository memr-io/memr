// A tab of the phone app whose screen draws its own header (the timeline).
import { Stack } from "expo-router";
import { TabRoot } from "../ui/PhoneScreen.native";
import { useTheme } from "../ui/theme";

export default function BareStack() {
  const t = useTheme();
  return <TabRoot.Provider value><Stack screenOptions={{ headerShown: false, animation: "none", contentStyle: { backgroundColor: t.page } }} /></TabRoot.Provider>;
}
