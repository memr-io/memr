// What the phone app raises as a sheet, in a browser: a page of its own with a Close. It is made afresh each time it opens, as a screen left
// behind here is otherwise kept, with what was typed in it.
import { useIsFocused } from "expo-router";
import type { ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { useDocTitle } from "./doc-title";
import { useLeave } from "./nav-trail";
import { HeaderButton } from "./PhoneScreen";
import { useTheme } from "./theme";

export function SheetPage({ title, children }: { title: string; children: ReactNode }) {
  const t = useTheme();
  const leave = useLeave();
  useDocTitle(title);
  if (!useIsFocused()) return null;
  return (
    <ScrollView style={{ backgroundColor: t.raised }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ width: "100%", maxWidth: 560, alignSelf: "center" }}>
      <View style={{ alignItems: "flex-end", paddingHorizontal: 10, paddingTop: 4, marginBottom: -16 }}><HeaderButton action={{ label: "Close", onPress() {} }} onPress={leave} /></View>
      {children}
    </ScrollView>
  );
}
