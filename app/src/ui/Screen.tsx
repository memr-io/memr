import { usePathname } from "expo-router";
import { createContext, useCallback, useRef, type ComponentRef, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { TABS } from "../core/routes";
import { useDocTitle } from "./doc-title";
import { useKeyboardRoom } from "./keyboard-room";
import { useBack } from "./nav-trail";
import { usePhone, type ScreenChrome } from "./phone";
import { PhoneScreen } from "./PhoneScreen";
import { size, useTheme } from "./theme";

/** Where a view starts: these have their tab, so they need no Back. */
const VIEWS = new Set([...TABS.map((x) => `/${x.route}`), "/timeline/graph", "/timeline/calendar", "/timeline/journal", "/"]);

/** The screen's scrolling element on the web (react-native-web's ScrollView node), or null: a diagram measures the room to
 *  its right edge from it, to grow past the text column, and a middle-button drag on a diagram scrolls it. */
export const ScreenScroller = createContext<() => HTMLElement | null>(() => null);

/** A screen's scrolling body with its title. The rest is for the phone app's header (PhoneScreen): a browser's screens draw their own
 *  buttons in the page and leave it unused. */
export function Screen(props: ScreenChrome & { title: string; heading?: ReactNode; still?: boolean; bare?: boolean; children?: ReactNode }) {
  return usePhone() ? <PhoneScreen {...props} /> : <PageScreen title={props.title}>{props.children}</PageScreen>;
}

function PageScreen({ title, children }: { title: string; children?: ReactNode }) {
  const t = useTheme();
  useDocTitle(title);
  const path = usePathname();
  // A screen opened from a view (a note, an event, a page) gets a Back to where it was opened from: in the phone app because
  // the tab navigator has no header and iOS no back gesture between its screens, and in a browser too, where the browser's own
  // Back is easy to miss (an installed app has none). It goes to the screen shown before, whichever view that was (a search,
  // another note), not just one step back inside this view. The view it returns to is still mounted, so it is as it was left.
  const goBack = useBack();
  const back = !VIEWS.has(path) && goBack;
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const room = useKeyboardRoom(scroll);
  const scroller = useCallback(() => {
    if (Platform.OS !== "web") return null;
    const n = (scroll.current as unknown as { getScrollableNode?: () => unknown } | null)?.getScrollableNode?.();
    return typeof HTMLElement !== "undefined" && n instanceof HTMLElement ? n : null;
  }, []);
  // "handled": with the keyboard up, a tap on a button acts at once instead of only closing the keyboard
  // and scrolling puts the keyboard away, as phone apps do (on a phone only: react-native-web blurs the focused field on any
  // scroll, so a field that scrolls into view, or a page that moves while one types, would lose the typing)
  return (
    <ScreenScroller.Provider value={scroller}>
      <ScrollView ref={scroll} {...room.props} contentContainerStyle={[styles.page, room.bottom ? { paddingBottom: 16 + room.bottom } : null]} keyboardShouldPersistTaps="handled" keyboardDismissMode={Platform.OS === "web" ? "none" : "on-drag"}>
        {back ? (
          <Pressable accessibilityRole="button" onPress={back} hitSlop={12} style={styles.back}>
            <Text style={{ color: t.accent, fontSize: size.body }}>‹ Back</Text>
          </Pressable>
        ) : null}
        <Text accessibilityRole="header" aria-level={2} style={[styles.title, { color: t.ink }]}>{title}</Text>
        {children}
      </ScrollView>
    </ScreenScroller.Provider>
  );
}

/** What a screen shows until its step of the rewrite lands. */
export function NotYet({ step }: { step: number }) {
  const t = useTheme();
  return <View><Text style={{ color: t.muted }}>Not built yet (step {step} of the rewrite). The current app at / has it.</Text></View>;
}

const styles = StyleSheet.create({
  // the text column: 920px at most for reading, centered in the space beside the nav (its text stays left-aligned)
  page: { padding: 16, gap: 8, width: "100%", maxWidth: 920, alignSelf: "center" },
  title: { fontSize: size.title, fontWeight: "600" },
  back: { alignSelf: "flex-start", paddingVertical: 4 },
});
