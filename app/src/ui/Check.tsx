import { Pressable, StyleSheet } from "react-native";
import { Tick } from "./icons";
import { haptic } from "./haptics";
import { usePhone } from "./phone";
import { radius, useTheme } from "./theme";

/** A to-do's done box. */
export function Check({ checked, onChange, label = "Done", disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: string; disabled?: boolean }) {
  const t = useTheme();
  // a phone's is a circle with a thumb's worth of room around it, felt as it is ticked
  if (usePhone()) {
    return (
      <Pressable role="checkbox" aria-checked={checked} aria-label={label} disabled={disabled} hitSlop={11} onPress={() => { haptic.tick(); onChange(!checked); }}
        style={({ pressed }) => [styles.round, { borderColor: checked || pressed ? t.accent : t.axis, backgroundColor: checked ? t.accent : pressed ? t.accentSoft : "transparent" }]}>
        {checked ? <Tick size={14} color={t.page} /> : null}
      </Pressable>
    );
  }
  return (
    <Pressable role="checkbox" aria-checked={checked} aria-label={label} disabled={disabled} onPress={() => onChange(!checked)} hitSlop={8}
      style={[styles.box, { borderColor: checked ? t.accent : t.axis, backgroundColor: checked ? t.accent : "transparent" }]}>
      {checked ? <Tick color={t.page} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({ round: { width: 23, height: 23, borderWidth: 1.75, borderRadius: 12, alignItems: "center", justifyContent: "center" }, box: { width: 18, height: 18, borderWidth: 1.5, borderRadius: radius, alignItems: "center", justifyContent: "center", marginTop: 2 } });
