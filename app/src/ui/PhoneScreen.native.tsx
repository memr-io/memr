// A screen of the phone app: the system's own header over a scrolling body. A tab's first screen has its title in the header (iOS:
// large, shrinking as the page scrolls); a page opened from one shows its title in full in the page, as titles here are often long, and in
// the header once that has scrolled away. What a page can do sits in the header: a button or two, the rest behind "…".
import { useQueryClient } from "@tanstack/react-query";
import { Stack, useIsFocused, usePreventRemove, useRouter, useScrollToTop } from "expo-router";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactElement } from "react";
import { Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { confirm } from "./confirm";
import { haptic } from "./haptics";
import { ActionIcon } from "./icons";
import { useKeyboardRoom } from "./keyboard-room";
import { NamespaceButton } from "./Namespaces";
import { NativeMenu } from "./NativeMenu";
import type { Action, MenuAction } from "./phone";
import { touch } from "./phone";
import type { PhoneScreenProps } from "./PhoneScreen";
import { size, useTheme } from "./theme";

const ios = Platform.OS === "ios";
/** True for the first screen of a tab: no Back, its title in the header, the tab bar under it. */
export const TabRoot = createContext(false);

/** Pulling the page down reads everything on screen again. */
export function useRefresh(): ReactElement<object> {
  const t = useTheme();
  const qc = useQueryClient();
  const [on, setOn] = useState(false);
  const pull = async () => {
    haptic.tick();
    setOn(true);
    try { await qc.refetchQueries({ type: "active" }); } finally { setOn(false); }
  };
  return <RefreshControl refreshing={on} onRefresh={() => void pull()} tintColor={t.accent} colors={[t.accent]} progressBackgroundColor={t.raised} />;
}

/** The screen's header: its title (or `center` in its place), its buttons, and on a tab's first screen the namespace shown. */
export function PhoneHeader({ title, center, actions = [], menu = [] }: { title: string; center?: ReactElement; actions?: Action[]; menu?: MenuAction[] }) {
  const root = useContext(TabRoot);
  const t = useTheme();
  // The header is told again only when what it shows changes; a press always runs the latest render's action.
  const now = useRef({ actions, menu, center });
  now.current = { actions, menu, center };
  const shows = JSON.stringify([actions.map((a) => [a.label, a.icon, a.text, a.disabled, a.strong]), menu.map((m) => [m.id, m.title, m.danger, m.on])]);
  const centred = center ? String(center.key) : "";
  const options = useMemo(() => {
    const a = now.current.actions, m = now.current.menu;
    return {
      title,
      ...(now.current.center ? { headerTitle: () => now.current.center!, headerLargeTitleEnabled: false, headerBackVisible: false,
        // iOS centers it, so one button goes to its other side; Android starts at the edge
        ...(ios && a.length > 2 ? { headerTitleAlign: "center" as const, headerLeft: () => <HeaderButton action={a[0]} onPress={() => now.current.actions[0]?.onPress()} /> } : { headerTitleAlign: "left" as const }) }
        : root && ios ? { headerLeft: () => <NamespaceButton /> }
        : root ? { headerTitle: () => <View><Text role="heading" style={{ color: t.ink, fontSize: 22, fontWeight: "600" }}>{title}</Text><NamespaceButton small /></View> } : {}),
      headerRight: a.length || m.length ? () => (
        <View style={styles.buttons}>
          {a.map((x, i) => now.current.center && ios && a.length > 2 && i === 0 ? null : <HeaderButton key={x.label} action={x} onPress={() => now.current.actions[i]?.onPress()} />)}
          {m.length ? (
            <NativeMenu title="" options={m.map((x) => ({ id: x.id, title: x.title, danger: x.danger, on: x.on }))} onPick={(id) => now.current.menu.find((x) => x.id === id)?.run()}>
              <View role="button" aria-label="More" style={styles.button}><ActionIcon name="more" color={t.accent} /></View>
            </NativeMenu>
          ) : null}
        </View>
      ) : undefined,
    };
  }, [title, shows, centred, root, t]);
  return <Stack.Screen options={options} />;
}

export function HeaderButton({ action: a, onPress }: { action: Action; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable role="button" aria-label={a.label} disabled={a.disabled} onPress={onPress} hitSlop={4}
      style={({ pressed }) => [styles.button, { opacity: a.disabled ? 0.4 : pressed ? 0.5 : 1 }]}>
      {a.icon ? <ActionIcon name={a.icon} color={t.accent} /> : <Text style={{ color: t.accent, fontSize: 17, fontWeight: a.strong ? "600" : "400" }}>{a.text ?? a.label}</Text>}
    </Pressable>
  );
}

/** `header`: in place of the header it would make. `heading`: what goes over a page's title (where it sits). `still`: the page does not refresh by pulling (a form). */
export function PhoneScreen({ title, heading, still, header, actions, menu, children }: PhoneScreenProps) {
  const root = useContext(TabRoot);
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  useScrollToTop(scroll);
  const room = useKeyboardRoom(scroll, useIsFocused());
  const onScroll = (room.props as { onScroll?: (e: unknown) => void }).onScroll;
  const refresh = useRefresh();
  // where the title in the page ends, and whether it has scrolled out of sight
  const end = useRef(Infinity);
  const [past, setPast] = useState(false);
  const titled = !root && !still;
  // iOS keeps content clear of the home bar itself (contentInsetAdjustmentBehavior)
  const under = root || ios ? 0 : insets.bottom;
  return (
    <>
      <ScrollView ref={scroll} {...room.props} contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" keyboardDismissMode={ios ? "interactive" : "on-drag"}
        scrollEventThrottle={32} refreshControl={still ? undefined : refresh as never}
        onScroll={(e) => { onScroll?.(e); if (titled) setPast(e.nativeEvent.contentOffset.y > end.current); }}
        contentContainerStyle={[styles.page, { paddingBottom: 24 + Math.max(under, room.bottom) }]}>
        {titled ? (
          <View style={{ gap: 4 }} onLayout={(e) => { end.current = e.nativeEvent.layout.y + e.nativeEvent.layout.height - 8; }}>
            {heading}
            <Text role="heading" style={{ color: t.ink, fontSize: size.title, lineHeight: 32, fontWeight: "700", letterSpacing: -0.3 }}>{title}</Text>
          </View>
        ) : null}
        {children}
      </ScrollView>
      {/* an editor's header is its own (EditorChrome) */}
      {still ? null : header ?? <PhoneHeader title={titled && !past ? "" : title} actions={actions} menu={menu} />}
    </>
  );
}

/** An editor's header: Cancel, what it edits, Save. Leaving with changes unsaved (Cancel, Android's Back) asks first. `leaving`: where to
 *  go now that it is saved, which asks nothing. */
export function EditorChrome({ title, save, busy, dirty, leaving, onSave, onCancel }: { title: string; save: string; busy: boolean; dirty: boolean; leaving: (() => void) | null; onSave: () => void; onCancel: () => void }) {
  const router = useRouter();
  const t = useTheme();
  const now = useRef({ onSave, onCancel });
  now.current = { onSave, onCancel };
  const [drop, setDrop] = useState(false);
  usePreventRemove(dirty && !leaving && !drop, () => {
    void confirm("Discard your changes?", "Discard", "Keep editing").then((yes) => { if (yes) setDrop(true); });
  });
  // a moment later, once the screen may be left again
  useEffect(() => {
    const go = leaving ?? (drop ? () => router.back() : null);
    if (!go) return;
    const id = setTimeout(go, 0);
    return () => clearTimeout(id);
  }, [leaving, drop]); // eslint-disable-line react-hooks/exhaustive-deps
  const options = useMemo(() => ({
    title, headerTitleAlign: "center" as const, headerBackVisible: false,
    headerLeft: () => <HeaderButton action={{ label: "Cancel", onPress() {} }} onPress={() => now.current.onCancel()} />,
    headerRight: () => <HeaderButton action={{ label: save, strong: true, disabled: busy, onPress() {} }} onPress={() => now.current.onSave()} />,
  }), [title, save, busy, t]);
  return <Stack.Screen options={options} />;
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: touch.pad, paddingTop: 8, gap: 12, width: "100%", maxWidth: 760, alignSelf: "center" },
  buttons: { flexDirection: "row", alignItems: "center" },
  button: { minWidth: 40, height: 40, paddingHorizontal: 6, alignItems: "center", justifyContent: "center" },
});
