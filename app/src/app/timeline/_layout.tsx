// Keeps everything under /timeline/ in one screen of the tab navigator (see app/_layout.tsx), so the view stays lit inside it.
// A narrow window has the phone's bar over the four views.
import { Slot } from "expo-router";
import { View } from "react-native";
import { TimelineBar } from "../../ui/TimelineBar";
import { usePhone } from "../../ui/phone";

export default function Layout() {
  // the same tree either way, so that a window made wider keeps the view as it is
  const phone = usePhone();
  return <View style={{ flex: 1 }}>{phone ? <TimelineBar /> : null}<View style={{ flex: 1 }}><Slot /></View></View>;
}
