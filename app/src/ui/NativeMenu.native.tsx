// The system's own pull-down menu on iOS and Android (@react-native-menu/menu), opened by a tap on its child.
import { MenuView } from "@react-native-menu/menu";
import type { ReactNode } from "react";
import type { MenuOption } from "./NativeMenu";

export type { MenuOption };
export function NativeMenu({ title, options, onPick, children }: { title: string; options: MenuOption[]; onPick: (id: string) => void; children: ReactNode }) {
  return (
    <MenuView title={title} shouldOpenOnLongPress={false} onPressAction={({ nativeEvent }) => onPick(nativeEvent.event)}
      actions={options.map((o) => ({ id: o.id, title: o.title, state: o.on ? "on" : "off" }))}>
      {children}
    </MenuView>
  );
}
