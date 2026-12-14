// The frame around every screen: a header (the install's name, search), then a sidebar on wide screens or a tab bar on phones.
import { Link, usePathname } from "expo-router";
import { useEffect, useRef, type ComponentRef, type ReactNode } from "react";
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { caps, ext } from "../core/shared";
import { TABS, tabFor, type Tab } from "../core/routes";
import { OutIcon, TabIcon } from "./icons";
import { useWide } from "./layout";
import { StatusLine, StatusProvider } from "./status";
import { NamespaceSwitcher } from "./Namespaces";
import { SearchBox } from "./SearchBox";
import { radius, size, useTheme } from "./theme";

export function Shell({ children }: { children: ReactNode }) {
  const t = useTheme();
  const wide = useWide();
  const insets = useSafeAreaInsets();
  const active = tabFor(usePathname());
  return (
    <StatusProvider>
    <View style={[styles.root, { backgroundColor: t.page, paddingTop: insets.top }]}>
      <Header />
      <View style={styles.body}>
        {wide && <Sidebar active={active} />}
        <View style={styles.main} accessibilityRole="none">{children}</View>
      </View>
      <StatusLine />
      {!wide && <TabBar active={active} bottom={insets.bottom} />}
    </View>
    </StatusProvider>
  );
}

function Header() {
  const t = useTheme();
  const wide = useWide();
  const name = caps().name || "memr";
  const box = useRef<ComponentRef<typeof TextInput>>(null);
  // Ctrl+K (Cmd+K on a Mac), or "/" outside a text field, jumps to the search box.
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const key = (ev: KeyboardEvent) => {
      if (ev.defaultPrevented || ev.altKey || ev.shiftKey) return;
      const typing = !!(document.activeElement as HTMLElement | null)?.closest?.("input, select, textarea, [contenteditable]");
      const mod = ev.ctrlKey || ev.metaKey;
      if (mod ? ev.key.toLowerCase() === "k" && !(ev.ctrlKey && ev.metaKey) : ev.key === "/" && !typing) {
        ev.preventDefault();
        box.current?.focus();
      } else if (!mod && (ev.key === "ArrowDown" || ev.key === "ArrowUp")) {
        // The up and down arrows move between the rows of the list on screen (their titles are marked data-row).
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
  return (
    <View style={[styles.header, { borderBottomColor: t.grid, backgroundColor: t.surface }]} accessibilityRole="header">
      <Link href="/todos" style={StyleSheet.flatten([styles.brand, { color: t.ink }])}>{name}</Link>
      {caps().version && wide ? <Text style={[styles.version, { color: t.muted }]}>v{caps().version}</Text> : null}
      <NamespaceSwitcher />
      <View style={{ flex: 1 }} />
      <SearchBox ref={box} />
    </View>
  );
}

function Sidebar({ active }: { active: Tab | null }) {
  const t = useTheme();
  return (
    <View style={[styles.sidebar, { borderRightColor: t.grid, backgroundColor: t.surface }]} role="navigation" aria-label="Views" testID="sidebar">
      {TABS.map((x) => (
        <Link key={x.tab} href={x.href} asChild>
          <Pressable accessibilityRole="link" aria-current={active === x.tab ? "page" : undefined}
            style={StyleSheet.flatten([styles.sideItem, active === x.tab && { backgroundColor: t.page }])}>
            <TabIcon tab={x.tab} size={16} color={active === x.tab ? t.accent : t.muted} />
            <Text style={{ color: active === x.tab ? t.accent : t.ink, fontSize: size.body, fontWeight: active === x.tab ? "600" : "400" }}>{x.label}</Text>
          </Pressable>
        </Link>
      ))}
      {(ext().links ?? []).map((x) => (
        <Link key={x.href} href={x.href as never} asChild>
          <Pressable accessibilityRole="link" style={styles.sideItem}>
            <OutIcon size={16} color={t.muted} />
            <Text style={{ color: t.ink, fontSize: size.body }}>{x.label}</Text>
          </Pressable>
        </Link>
      ))}
    </View>
  );
}

function TabBar({ active, bottom }: { active: Tab | null; bottom: number }) {
  const t = useTheme();
  return (
    <View style={[styles.tabbar, { borderTopColor: t.grid, backgroundColor: t.surface, paddingBottom: bottom }]} role="navigation" aria-label="Views" testID="tabbar">
      {TABS.map((x) => (
        <Link key={x.tab} href={x.href} asChild>
          <Pressable accessibilityRole="link" aria-current={active === x.tab ? "page" : undefined} style={styles.tab}>
            <TabIcon tab={x.tab} size={20} color={active === x.tab ? t.accent : t.muted} />
            <Text style={{ color: active === x.tab ? t.accent : t.muted, fontSize: 11 }}>{x.label}</Text>
          </Pressable>
        </Link>
      ))}
      {(ext().links ?? []).map((x) => (
        <Link key={x.href} href={x.href as never} asChild>
          <Pressable accessibilityRole="link" style={styles.tab}>
            <OutIcon size={20} color={t.muted} />
            <Text style={{ color: t.muted, fontSize: 11 }}>{x.label}</Text>
          </Pressable>
        </Link>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { zIndex: 10, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, height: 52, borderBottomWidth: StyleSheet.hairlineWidth },
  brand: { fontSize: size.title, fontWeight: "600" },
  version: { fontSize: size.small },
  search: { borderWidth: 1, borderRadius: radius, paddingHorizontal: 10, paddingVertical: 6, minWidth: 160, maxWidth: 320, flexShrink: 1, fontSize: size.body },
  body: { flex: 1, flexDirection: "row" },
  main: { flex: 1 },
  sidebar: { width: 220, paddingVertical: 8, borderRightWidth: StyleSheet.hairlineWidth },
  sideItem: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingVertical: 8 },
  tabbar: { flexDirection: "row", borderTopWidth: StyleSheet.hairlineWidth },
  tab: { flex: 1, alignItems: "center", paddingVertical: 6, gap: 2 },
});
