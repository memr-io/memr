// The inside of a sheet (Root presents it, with the system's handle and its swipe to close): a title, then its content.
import type { ReactNode } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme } from "../ui/theme";

export function Sheet({ title, children }: { title: string; children: ReactNode }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.body, { paddingBottom: 16 + (Platform.OS === "android" ? insets.bottom : Math.max(insets.bottom - 8, 0)) }]}>
      <Text role="heading" style={{ color: t.ink, fontSize: 20, fontWeight: "700" }}>{title}</Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({ body: { paddingHorizontal: 20, paddingTop: 26, gap: 14 } });
