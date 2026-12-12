import type { ReactNode } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { size, useTheme } from "./theme";

/** A screen's scrolling body with its title. */
export function Screen({ title, children }: { title: string; children?: ReactNode }) {
  const t = useTheme();
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text accessibilityRole="header" aria-level={2} style={[styles.title, { color: t.ink }]}>{title}</Text>
      {children}
    </ScrollView>
  );
}

/** What a screen shows until its step of the rewrite lands. */
export function NotYet({ step }: { step: number }) {
  const t = useTheme();
  return <View><Text style={{ color: t.muted }}>Not built yet (step {step} of the rewrite). The current app at / has it.</Text></View>;
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 8, maxWidth: 920 },
  title: { fontSize: size.title, fontWeight: "600" },
});
