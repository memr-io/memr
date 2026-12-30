// What can be done to a lane, behind one "…" at its row's end: a phone has no room for a line of buttons under each.
import { Platform, View } from "react-native";
import { ActionIcon } from "../icons";
import { NativeMenu } from "../NativeMenu";
import { touch, type MenuAction } from "../phone";
import { useTheme } from "../theme";

export function RowMenu({ name, busy, actions }: { name: string; busy: boolean; actions: (MenuAction | false)[] }) {
  const t = useTheme();
  const list = actions.filter((x): x is MenuAction => !!x);
  return (
    <NativeMenu title={name} label={`More for ${name}`} options={list.map(({ id, title, danger }) => ({ id, title, danger }))} onPick={(id) => { if (!busy) list.find((x) => x.id === id)?.run(); }}>
      <View {...(Platform.OS === "web" ? {} : { accessible: true, role: "button" as const, "aria-label": `More for ${name}` })} style={{ width: 40, height: touch.target, alignItems: "center", justifyContent: "center" }}><ActionIcon name="more" color={t.ink2} /></View>
    </NativeMenu>
  );
}
