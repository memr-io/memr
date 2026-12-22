// A row to choose in a sheet or a settings list: words, maybe a lane's color before them, and a tick (or something else) after.
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Tick } from "../ui/icons";
import { touch } from "../ui/phone";
import { size, useTheme } from "../ui/theme";

export function PickRow({ text, on, color, right, disabled, many, onPress }: { text: string; on?: boolean; color?: string; right?: ReactNode; disabled?: boolean; many?: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable role={many ? "checkbox" : "button"} aria-label={text} aria-checked={many ? !!on : undefined} aria-selected={many ? undefined : on} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.row, { borderBottomColor: t.grid, opacity: pressed ? 0.5 : 1 }]}>
      {color ? <View style={[styles.swatch, { borderColor: color, backgroundColor: on ? color : "transparent" }]} /> : null}
      <Text numberOfLines={1} style={{ flex: 1, color: many && !on ? t.muted : t.ink, fontSize: size.body, fontWeight: on && !many ? "600" : "400" }}>{text}</Text>
      {right ?? (on ? <Tick size={18} strokeWidth={2.5} color={t.accent} /> : null)}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: touch.target + 2, borderBottomWidth: StyleSheet.hairlineWidth },
  swatch: { width: 14, height: 14, borderRadius: 7, borderWidth: 2 },
});
