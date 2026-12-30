// A screen of the phone's look in a narrow browser window: what PhoneScreen.native.tsx draws with the system's header, drawn here by hand. The bar
// is the screen's own, over its scrolling body: a tab's first screen has the space shown at the left and its title large in the page, one
// opened from it a Back; the title moves into the bar once it has scrolled away.
import { useIsFocused, usePathname, useScrollToTop } from "expo-router";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ComponentRef, type ReactElement, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isView } from "../core/routes";
import { Updating } from "./Busy";
import { confirm } from "./confirm";
import { useDocTitle } from "./doc-title";
import { ActionIcon, BackIcon } from "./icons";
import { NamespaceButton } from "./Namespaces";
import { NativeMenu } from "./NativeMenu";
import { useLeave } from "./nav-trail";
import { touch, type Action, type MenuAction, type ScreenChrome } from "./phone";
import { ScreenScroller } from "./scroller";
import { size, useTheme } from "./theme";

export type PhoneScreenProps = ScreenChrome & { title: string; heading?: ReactNode; still?: boolean; bare?: boolean; children?: ReactNode };

/** The phone app's stacks say this of a tab's first screen; here the address does (useRoot). */
export const TabRoot = createContext(false);

/** A browser has its own way to read a page again. */
export function useRefresh(): ReactElement<object> | undefined { return undefined; }

/** True for a tab's first screen. A screen left behind stays drawn, out of sight, and keeps the answer it had. */
function useRoot(): boolean {
  const path = usePathname(), focused = useIsFocused();
  const root = useRef(isView(path));
  if (focused) root.current = isView(path);
  return root.current;
}

/** `named`: the title is the page's only one, not a second showing of the one in it. */
function Bar({ title, named, left, right }: { title: string; named?: boolean; left?: ReactNode; right?: ReactNode }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View testID="phone-bar" style={[styles.bar, { backgroundColor: t.page, paddingTop: insets.top }]}>
      <View style={styles.side}>{left}</View>
      <Text numberOfLines={1} {...(named ? { role: "heading" as const, "aria-level": 2 } : { "aria-hidden": true })} style={[styles.barTitle, { color: t.ink }]}>{title}</Text>
      <View style={[styles.side, styles.right]}>{right}</View>
    </View>
  );
}

function BackButton() {
  const t = useTheme();
  const leave = useLeave();
  return (
    <Pressable role="button" aria-label="Back" onPress={leave} hitSlop={4} style={({ pressed }) => [styles.button, { opacity: pressed ? 0.5 : 1 }]}>
      <BackIcon size={26} color={t.accent} />
    </Pressable>
  );
}

/** The screen's bar. `quiet`: its title is in the page just now, so the bar leaves it out. */
export function PhoneHeader({ title, quiet, actions = [], menu = [] }: { title: string; small?: boolean; quiet?: boolean; actions?: Action[]; menu?: MenuAction[] }) {
  const t = useTheme();
  const root = useRoot();
  useDocTitle(title);
  return (
    <Bar title={quiet ? "" : title} named={quiet === undefined} left={root ? <NamespaceButton /> : <BackButton />} right={
      <>
        <Updating compact />
        {actions.map((x) => <HeaderButton key={x.label} action={x} onPress={x.onPress} />)}
        {menu.length ? (
          <NativeMenu title="" label="More" options={menu.map((x) => ({ id: x.id, title: x.title, danger: x.danger, on: x.on }))} onPick={(id) => menu.find((x) => x.id === id)?.run()}>
            <View style={styles.button}><ActionIcon name="more" color={t.accent} /></View>
          </NativeMenu>
        ) : null}
      </>
    } />
  );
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

type Chrome = { title: string; save: string; busy: boolean; onSave: () => void; onCancel: () => void };
/** An editor inside the page fills in the page's bar. */
const EditorBar = createContext<(c: Chrome | null) => void>(() => {});

/** `bare`: something else is its header. `heading`: what goes over a page's title (where it sits). `still`: a form, whose bar is its editor's. */
export function PhoneScreen({ title, heading, still, bare, actions, menu, children }: PhoneScreenProps) {
  const t = useTheme();
  const root = useRoot();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  useScrollToTop(scroll);
  useDocTitle(title);
  const scroller = useCallback(() => {
    const n = (scroll.current as unknown as { getScrollableNode?: () => unknown } | null)?.getScrollableNode?.();
    return typeof HTMLElement !== "undefined" && n instanceof HTMLElement ? n : null;
  }, []);
  const end = useRef(Infinity); // where the title in the page ends
  const [past, setPast] = useState(false);
  const [editor, setEditor] = useState<Chrome | null>(null);
  const titled = !still && !bare;
  return (
    <ScreenScroller.Provider value={scroller}>
      <EditorBar.Provider value={setEditor}>
        <View style={{ flex: 1 }}>
          {bare ? null : !still ? <PhoneHeader title={title} quiet={!past} actions={actions} menu={menu} />
            : editor ? (
              <Bar title={editor.title} named left={<HeaderButton action={{ label: "Cancel", onPress() {} }} onPress={editor.onCancel} />}
                right={<HeaderButton action={{ label: editor.save, strong: true, disabled: editor.busy, onPress() {} }} onPress={editor.onSave} />} />
            ) : <Bar title="" left={<BackButton />} />}
          <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode="none" scrollEventThrottle={32} style={{ flex: 1 }}
            onScroll={(e) => { if (titled) setPast(e.nativeEvent.contentOffset.y > end.current); }} contentContainerStyle={styles.page}>
            {titled ? (
              <View style={{ gap: 4 }} onLayout={(e) => { end.current = e.nativeEvent.layout.y + e.nativeEvent.layout.height - 8; }}>
                {heading}
                <Text role="heading" aria-level={2} style={root ? [styles.large, { color: t.ink }] : { color: t.ink, fontSize: size.title, lineHeight: 32, fontWeight: "700", letterSpacing: -0.3 }}>{title}</Text>
              </View>
            ) : null}
            {children}
          </ScrollView>
        </View>
      </EditorBar.Provider>
    </ScreenScroller.Provider>
  );
}

/** An editor's bar: Cancel, what it edits, Save. Cancel with changes unsaved asks first. `leaving`: where to go now that it is saved. */
export function EditorChrome({ title, save, busy, dirty, leaving, onSave, onCancel }: { title: string; save: string; busy: boolean; dirty: boolean; leaving: (() => void) | null; onSave: () => void; onCancel: () => void }) {
  const show = useContext(EditorBar);
  const now = useRef({ onSave, onCancel, dirty });
  now.current = { onSave, onCancel, dirty };
  useEffect(() => {
    show({
      title, save, busy, onSave: () => now.current.onSave(),
      onCancel: () => {
        if (!now.current.dirty) return now.current.onCancel();
        void confirm("Discard your changes?", "Discard", "Keep editing").then((yes) => { if (yes) now.current.onCancel(); });
      },
    });
    return () => show(null);
  }, [show, title, save, busy]);
  useEffect(() => { leaving?.(); }, [leaving]);
  return null;
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", minHeight: 48, paddingHorizontal: 8, zIndex: 2 },
  side: { flexGrow: 1, flexBasis: 0, flexDirection: "row", alignItems: "center", minWidth: 0 },
  right: { justifyContent: "flex-end" },
  barTitle: { flexShrink: 1, maxWidth: "56%", fontSize: 17, fontWeight: "600", textAlign: "center" },
  page: { paddingHorizontal: touch.pad, paddingTop: 4, paddingBottom: 24, gap: 12, width: "100%", maxWidth: 760, alignSelf: "center" },
  large: { fontSize: 34, lineHeight: 41, fontWeight: "700", letterSpacing: 0.3 },
  button: { minWidth: 40, height: 40, paddingHorizontal: 6, alignItems: "center", justifyContent: "center" },
});
