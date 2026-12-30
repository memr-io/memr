// A menu of things to do in a browser: a list over the foot of the page, opened by a press on its child (NativeMenu.native.tsx has the system's).
// Picking one of several values is a <select> here (Choice in form.tsx), not this.
import { useState, type ReactNode } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { touch } from "./phone";
import { size, useTheme } from "./theme";

export type MenuOption = { id: string; title: string; on?: boolean; danger?: boolean };
export function NativeMenu({ title, label, options, onPick, children }: { title: string; label?: string; options: MenuOption[]; onPick: (id: string) => void; children: ReactNode }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const row = [styles.row, { borderTopColor: t.grid }];
  return (
    <>
      <Pressable role="button" aria-label={label || title} aria-haspopup="menu" aria-expanded={open} onPress={() => setOpen(true)} style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}>{children}</Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={[styles.scrim, { backgroundColor: t.scrim }]}>
          <Pressable aria-label="Close the menu" tabIndex={-1} style={StyleSheet.absoluteFill} onPress={() => setOpen(false)} />
          <View role="menu" aria-label={label || title} style={[styles.list, { backgroundColor: t.raised }]}>
            {options.map((o, i) => (
              <Pressable key={o.id} role="menuitem" onPress={() => { setOpen(false); onPick(o.id); }} style={({ pressed }) => [row, i ? null : styles.first, pressed && { backgroundColor: t.pageAlt }]}>
                <Text style={{ color: o.danger ? t.danger : t.ink, fontSize: size.body + 1, fontWeight: o.on ? "600" : "400" }}>{o.on ? `✓ ${o.title}` : o.title}</Text>
              </Pressable>
            ))}
          </View>
          <Pressable role="button" onPress={() => setOpen(false)} style={[styles.list, row, styles.first, { backgroundColor: t.raised }]}><Text style={{ color: t.accent, fontSize: size.body + 1, fontWeight: "600" }}>Cancel</Text></Pressable>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, justifyContent: "flex-end", padding: 10, gap: 8 },
  list: { width: "100%", maxWidth: 480, alignSelf: "center", borderRadius: 14, overflow: "hidden" },
  row: { minHeight: touch.target + 8, alignItems: "center", justifyContent: "center", paddingHorizontal: 16, borderTopWidth: StyleSheet.hairlineWidth },
  first: { borderTopWidth: 0 },
});
