import { useCanGoBack, usePathname, useRouter } from "expo-router";
import type { ReactNode } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { TABS } from "../core/routes";
import { size, useTheme } from "./theme";

/** Where a view starts: these have their tab, so they need no Back. */
const VIEWS = new Set([...TABS.map((x) => `/${x.route}`), "/timeline/graph", "/timeline/calendar", "/"]);

/** A screen's scrolling body with its title. */
export function Screen({ title, children }: { title: string; children?: ReactNode }) {
  const t = useTheme();
  const router = useRouter();
  const path = usePathname();
  // A browser has its own Back; in the phone app a screen opened from a view (a note, an event, a page) gets one here, since
  // the tab navigator has no header and iOS no back gesture between its screens.
  const canGoBack = useCanGoBack();
  const back = Platform.OS !== "web" && !VIEWS.has(path) && canGoBack;
  return (
    // "handled": with the keyboard up, a tap on a button acts at once instead of only closing the keyboard
    // and scrolling puts the keyboard away, as phone apps do
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
      {back ? (
        <Pressable accessibilityRole="button" onPress={() => router.back()} hitSlop={12} style={styles.back}>
          <Text style={{ color: t.accent, fontSize: size.body }}>‹ Back</Text>
        </Pressable>
      ) : null}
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
  back: { alignSelf: "flex-start", paddingVertical: 4 },
});
