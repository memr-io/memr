// The frame around every screen, over Expo Router's tab navigator (react-navigation's bottom tabs). A wide window has a header (the
// install's name, the namespace switcher, search) and the views down the side. A narrow one has the phone app's look: each screen brings its
// own bar (PhoneScreen.tsx), and the views are along the bottom of a view's first screen.
import { Link, usePathname, useRouter } from "expo-router";
import { BottomTabBar, Tabs, type BottomTabBarProps } from "expo-router/tabs";
import { useEffect, useRef, type ComponentRef } from "react";
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { caps, ext } from "../core/shared";
import { useReadAgain } from "../core/again";
import { barColor } from "../core/pwa";
import { TABS, UNTABBED, isSheet, isSheetPath, isView } from "../core/routes";
import { Toast } from "../native/Toast";
import { OutIcon, TabIcon } from "./icons";
import { useKeyboard } from "./keyboard";
import { useWide } from "./layout";
import { Updating } from "./Busy";
import { StatusLine, StatusProvider } from "./status";
import { NamespaceSwitcher } from "./Namespaces";
import { SearchBox } from "./SearchBox";
import { useRecordTrail } from "./nav-trail";
import { PhoneApp } from "./phone";
import { size, useTheme } from "./theme";
import { Scene, underSheet } from "./under";

export function Shell() {
  const t = useTheme();
  const wide = useWide();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const path = usePathname();
  const typing = useKeyboard(), keyboard = wide ? 0 : typing;
  useRecordTrail();
  useEffect(() => barColor(wide ? "surface" : "page"), [wide]);
  return (
    <PhoneApp.Provider value={!wide}>
    <StatusProvider>
    <View style={[styles.root, { backgroundColor: t.page, paddingTop: wide ? insets.top : 0, paddingBottom: keyboard }]}>
      {wide ? <Header /> : <PhoneExtras />}
      <View style={styles.body}>
        <Tabs
          backBehavior="history"
          tabBar={(props) => <Bar {...props} wide={wide} typing={!!keyboard} />}
          screenLayout={({ route, navigation, children }) => <Scene id={route.key} nav={navigation}>{children}</Scene>}
          screenOptions={{
            headerShown: false,
            // on Android the bar otherwise rides up above the keyboard and covers what is being typed
            tabBarHideOnKeyboard: true,
            tabBarPosition: wide ? "left" : "bottom",
            tabBarActiveTintColor: t.accent,
            tabBarInactiveTintColor: wide ? t.ink : t.muted,
            tabBarActiveBackgroundColor: wide ? t.page : undefined,
            // the library sizes a sidebar like a Material drawer (360); six short names need far less, so Bar sets the width
            // the bar draws no edge of its own: Bar does, so a deployment's links (ext.links) sit inside it too
            tabBarStyle: { backgroundColor: t.surface, borderTopWidth: 0, borderRightWidth: 0,
              // Android would draw the library's part raised, its shadow falling on the links beside it
              elevation: 0, ...(wide ? { minWidth: 0, flexGrow: 0 } : { flex: 1, height: 56 + insets.bottom, paddingTop: 2 }) },
            // wide screens get a narrow rail (the library's Material variant, the only one that puts a sidebar's labels under
            // the icons), so the pages have the room; phones keep the bottom bar
            tabBarVariant: wide ? "material" : "uikit",
            tabBarLabelPosition: wide ? "below-icon" : undefined,
            tabBarLabelStyle: { fontSize: wide ? 12 : 11, fontWeight: "500" },
            sceneStyle: { backgroundColor: t.page },
          }}>
          {TABS.map((x) => (
            <Tabs.Screen key={x.tab} name={x.route}
              // a note opened from the list goes over it: its tab goes back to the list, as the phone app's does
              listeners={{ tabPress: (e) => { if (!wide && x.tab === "notes" && path !== "/notes") { e.preventDefault(); router.navigate("/notes"); } } }}
              options={{
              title: x.label,
              tabBarIcon: ({ color }) => <TabIcon tab={x.tab} size={wide ? 20 : 23} color={String(color)} />,
            }} />
          ))}
          {UNTABBED.map((name) => <Tabs.Screen key={name} name={name} options={{ href: null, ...(isSheet(name) ? { sceneStyle: { backgroundColor: "transparent" } } : {}) }} />)}
        </Tabs>
      </View>
      {wide ? <StatusLine /> : <Toast />}
    </View>
    </StatusProvider>
    </PhoneApp.Provider>
  );
}

/** The library's own tab bar inside a landmark, followed on wide screens by the deployment's own links (memr.io: its blog), which are not
 * views of the app; a phone has those in Settings. A page opened from a view covers the phone's bar. */
function Bar({ wide, typing, ...props }: BottomTabBarProps & { wide: boolean; typing: boolean }) {
  const t = useTheme();
  const links = wide ? ext().links ?? [] : [];
  // under a sheet the bar stays as it was for the page there, with that page's view lit
  const path = usePathname(), last = useRef("");
  if (!isSheetPath(path)) last.current = path;
  if (!wide && (typing || !isView(last.current))) return null; // (typing: the room above the keyboard is for the page)
  const { state } = props, under = underSheet(state), at = state.routes.findIndex((r) => r.key === under);
  return (
    <View role="navigation" aria-label="Views" testID={wide ? "sidebar" : "tabbar"}
      style={[{ backgroundColor: t.surface, borderColor: t.grid }, wide ? styles.side : styles.bottom]}>
      <View style={wide ? undefined : styles.row}>
        <BottomTabBar {...props} state={at < 0 ? state : { ...state, index: at }} />
        {links.map((x) => (
          <Link key={x.href} href={x.href as never} asChild>
            <Pressable accessibilityRole="link" style={styles.sideLink}>
              <OutIcon size={20} color={t.muted} />
              <Text style={{ color: t.ink, fontSize: 12, fontWeight: "500" }}>{x.label}</Text>
            </Pressable>
          </Link>
        ))}
      </View>
    </View>
  );
}

/** What the phone's look has with no header to hold it: search by key opens its page, and what could not be read is read again. */
function PhoneExtras() {
  const router = useRouter();
  useReadAgain(usePathname());
  useKeys(() => router.push("/search"));
  return null;
}

/** Ctrl+K (Cmd+K on a Mac), or "/" outside a text field, searches; the up and down arrows move between the rows of the list on screen
 *  (their titles are marked data-row). */
function useKeys(search: () => void) {
  const now = useRef(search);
  now.current = search;
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const key = (ev: KeyboardEvent) => {
      if (ev.defaultPrevented || ev.altKey || ev.shiftKey) return;
      const typing = !!(document.activeElement as HTMLElement | null)?.closest?.("input, select, textarea, [contenteditable]");
      const mod = ev.ctrlKey || ev.metaKey;
      if (mod ? ev.key.toLowerCase() === "k" && !(ev.ctrlKey && ev.metaKey) : ev.key === "/" && !typing) {
        ev.preventDefault();
        now.current();
      } else if (!mod && (ev.key === "ArrowDown" || ev.key === "ArrowUp")) {
        const at = document.activeElement as HTMLElement | null;
        if (!at?.matches("[data-row]")) return;
        const rows = [...document.querySelectorAll<HTMLElement>("[data-row]")].filter((r) => r.getClientRects().length);
        const next = rows[rows.indexOf(at) + (ev.key === "ArrowDown" ? 1 : -1)];
        ev.preventDefault();
        next?.focus();
      }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
}

function Header() {
  const t = useTheme();
  const name = caps().name || "memr";
  const box = useRef<ComponentRef<typeof TextInput>>(null);
  useKeys(() => box.current?.focus());
  return (
    <View style={[styles.header, { borderBottomColor: t.grid, backgroundColor: t.surface }]} accessibilityRole="header">
      <Link href="/todos" style={StyleSheet.flatten([styles.brand, { color: t.ink }])}>{name}</Link>
      {caps().version ? <Text style={[styles.version, { color: t.muted }]}>v{caps().version}</Text> : null}
      <NamespaceSwitcher />
      <View style={{ flex: 1 }} />
      <Updating />
      <SearchBox ref={box} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { zIndex: 10, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, height: 52, borderBottomWidth: StyleSheet.hairlineWidth },
  brand: { fontSize: size.title, fontWeight: "600" },
  version: { fontSize: size.small },
  body: { flex: 1 },
  // a rail: room for the longest label ("Timeline", "Settings") under its icon, inside the library's 12 of padding at the
  // sides and each item's own 10
  side: { width: 96, borderRightWidth: StyleSheet.hairlineWidth },
  bottom: { borderTopWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: "row" },
  // as the library's rail items: the icon over its label, centred
  sideLink: { alignItems: "center", gap: 2, marginHorizontal: 6, paddingVertical: 8 },
});
