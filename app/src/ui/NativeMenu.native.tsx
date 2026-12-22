// The system's own pull-down menu on iOS and Android (@react-native-menu/menu), opened by a tap on its child.
// Expo Go has no @react-native-menu/menu (it is a native module only real builds include), so there a tap opens a plain
// list instead: iOS's action sheet, or a small sheet of rows on Android. The menu library is only loaded outside Expo Go.
import { isRunningInExpoGo } from "expo";
import { useState, type ComponentType, type ReactNode } from "react";
import { ActionSheetIOS, Modal, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import type { MenuOption } from "./NativeMenu";
import { radius, size, useTheme } from "./theme";

export type { MenuOption };
type Props = { title: string; options: MenuOption[]; onPick: (id: string) => void; children: ReactNode };

/** True inside the Expo Go app, which only carries the native modules Expo ships. */
// (Not expo-constants' executionEnvironment: Expo Go 58 reports "bare" there.)
export const inExpoGo = isRunningInExpoGo();

type MenuViewProps = {
  title: string; shouldOpenOnLongPress: boolean; children: ReactNode;
  onPressAction: (e: { nativeEvent: { event: string } }) => void;
  actions: { id: string; title: string; state?: "on" | "off" }[];
};
const MenuView: ComponentType<MenuViewProps> | null = inExpoGo ? null : require("@react-native-menu/menu").MenuView;

export function NativeMenu(props: Props) {
  const { title, options, onPick, children } = props;
  if (!MenuView) return <PlainMenu {...props} />;
  // Android draws a box to tick beside every row that has a state, "off" too, as if several could be picked: only the chosen
  // row gets one there.
  const off = Platform.OS === "android" ? {} : { state: "off" as const };
  return (
    <MenuView title={title} shouldOpenOnLongPress={false} onPressAction={({ nativeEvent }) => onPick(nativeEvent.event)}
      actions={options.map((o) => ({ id: o.id, title: o.title, ...(o.on ? { state: "on" as const } : off) }))}>
      {children}
    </MenuView>
  );
}

function PlainMenu({ title, options, onPick, children }: Props) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const press = () => {
    if (Platform.OS !== "ios") return setOpen(true);
    const labels = options.map((o) => (o.on ? `✓ ${o.title}` : o.title));
    ActionSheetIOS.showActionSheetWithOptions({ title, options: [...labels, "Cancel"], cancelButtonIndex: labels.length },
      (i) => { if (i < options.length) onPick(options[i].id); });
  };
  return (
    <>
      <Pressable onPress={press}>{children}</Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={[styles.scrim, { backgroundColor: t.scrim }]} onPress={() => setOpen(false)}>
          <View style={[styles.sheet, { backgroundColor: t.raised, borderColor: t.grid }]}>
            <Text style={[styles.title, { color: t.muted }]}>{title}</Text>
            {options.map((o) => (
              <Pressable key={o.id} role="menuitem" aria-checked={!!o.on} style={styles.row}
                onPress={() => { setOpen(false); onPick(o.id); }}>
                <Text style={{ color: o.on ? t.accent : t.ink, fontSize: size.body, fontWeight: o.on ? "600" : "400" }}>{o.title}</Text>
                {o.on ? <Text style={{ color: t.accent, fontSize: size.body }}>✓</Text> : null}
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, justifyContent: "center", padding: 32 },
  sheet: { borderRadius: radius * 2, borderWidth: StyleSheet.hairlineWidth, paddingVertical: 6 },
  title: { fontSize: size.small, paddingHorizontal: 16, paddingVertical: 8 },
  row: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 16, paddingVertical: 12 },
});
