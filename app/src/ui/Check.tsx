import { Pressable, StyleSheet, Text } from "react-native";
import { radius, useTheme } from "./theme";

/** A to-do's done box. */
export function Check({ checked, onChange, label = "Done", disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: string; disabled?: boolean }) {
  const t = useTheme();
  return (
    <Pressable role="checkbox" aria-checked={checked} aria-label={label} disabled={disabled} onPress={() => onChange(!checked)} hitSlop={8}
      style={[styles.box, { borderColor: checked ? t.accent : t.axis, backgroundColor: checked ? t.accent : "transparent" }]}>
      {checked ? <Text style={{ color: t.page, fontSize: 12, lineHeight: 14 }}>✓</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({ box: { width: 18, height: 18, borderWidth: 1.5, borderRadius: radius, alignItems: "center", justifyContent: "center", marginTop: 2 } });
