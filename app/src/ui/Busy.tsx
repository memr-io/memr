// Work in progress, shown plainly: a spinner with a short label ("Loading…") where a screen waits for its data, and
// "Updating…" in the header while what is on screen is read again (a live update, a save's refresh). With reduced motion
// the spinner is left out and the label alone says it. Both are a status region, so a screen reader hears them.
import { useIsFetching } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { useReducedMotion } from "./motion";
import { size, useTheme } from "./theme";

/** A screen (or part of one) waiting for its data: a large spinner over its label. */
export function Busy({ label = "Loading…" }: { label?: string }) {
  const t = useTheme();
  const reduce = useReducedMotion();
  return (
    <View role="status" aria-live="polite" testID="busy" style={styles.block}>
      {reduce ? null : <ActivityIndicator size="large" color={t.accent} />}
      <Text style={{ color: t.ink, fontSize: size.body, fontWeight: "600" }}>{label}</Text>
    </View>
  );
}

/** How long a refresh runs before "Updating…" shows, so a quick one does not flash. */
const SHOW_AFTER_MS = 250;

/** True while something already on screen is being read again. A first load is not counted: its screen shows Busy. */
export function useUpdating(): boolean {
  const n = useIsFetching({ predicate: (q) => q.state.data !== undefined });
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!n) { setShown(false); return; }
    const timer = setTimeout(() => setShown(true), SHOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, [n > 0]);
  return shown && n > 0;
}

/** The header's "Updating…": a spinner and its label while a refresh runs; nothing otherwise. The status region itself is
 * always there (empty when idle), so a screen reader announces the label when it appears. `compact` (a phone's header, with
 * no room for the words beside the search box): the spinner alone, or "…" with reduced motion, named for screen readers. */
export function Updating({ compact }: { compact?: boolean }) {
  const t = useTheme();
  const reduce = useReducedMotion();
  const on = useUpdating();
  return (
    <View role="status" aria-live="polite" testID="updating" style={styles.pill}>
      {on ? (
        <>
          {reduce ? null : <ActivityIndicator size="small" color={t.accent} accessibilityLabel={compact ? "Updating…" : undefined} />}
          {compact && !reduce ? null : <Text aria-label="Updating…" style={{ color: t.accent, fontSize: size.small, fontWeight: "600" }}>{compact ? "…" : "Updating…"}</Text>}
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { alignItems: "center", justifyContent: "center", gap: 10, paddingVertical: 32 },
  pill: { flexDirection: "row", alignItems: "center", gap: 6 },
});
