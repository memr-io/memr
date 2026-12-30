// The page a sheet came up over, in a browser's phone look: it stays in sight, though nothing on it can be reached, and its view's tab stays
// lit. The tab navigator hides every screen but the one in use (display: none), so the rule below shows that one again.
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ComponentRef, type ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { isSheet } from "../core/routes";

type Tabs = { index: number; routes: { key: string; name: string }[]; history?: { type: string; key?: string }[] };
/** The screen under the sheet that is open, by its key; undefined when none is open, or it was the first page opened. */
export function underSheet(s: Tabs): string | undefined {
  if (!isSheet(s.routes[s.index]?.name)) return undefined;
  for (const h of [...s.history ?? []].reverse()) {
    const r = h.type === "route" ? s.routes.find((x) => x.key === h.key) : undefined;
    if (r && !isSheet(r.name)) return r.key;
  }
  return undefined;
}

const CSS = "[data-under] { display: flex !important; }";
let added = false;
function addRule() {
  if (added || typeof CSSStyleSheet === "undefined") return;
  added = true;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  } catch { /* an old browser: a plain page */ }
}

type Nav = { getState(): unknown; addListener(type: "state", f: () => void): () => void };
/** Around each screen of the tab navigator, whose `nav` it is given. */
export function Scene({ id, nav, children }: { id: string; nav: Nav; children: ReactNode }) {
  const under = useSyncExternalStore((f) => nav.addListener("state", f), () => underSheet(nav.getState() as Tabs) === id, () => false);
  const el = useRef<ComponentRef<typeof View>>(null);
  useLayoutEffect(() => {
    if (Platform.OS !== "web" || !under) return;
    addRule();
    // the navigator's own wrapper, which it has just hidden (and made inert)
    let e = el.current as unknown as HTMLElement | null;
    while (e && e.style.display !== "none") e = e.parentElement;
    e?.setAttribute("data-under", "");
    return () => e?.removeAttribute("data-under");
  }, [under]);
  // the keyboard's place on the page: the browser forgets it while the page cannot be reached. Not a field: that would raise a phone's keyboard
  const place = useRef<HTMLElement | null>(null), was = useRef(false);
  useEffect(() => {
    const e = el.current as unknown as HTMLElement | null;
    if (Platform.OS !== "web" || !e) return;
    const see = (ev: FocusEvent) => { const e = ev.target as HTMLElement; place.current = e.closest<HTMLElement>("a, button, [role=button], [role=link]") ?? e; }; // (a press lands on the icon in a button)
    e.addEventListener("focusin", see);
    return () => e.removeEventListener("focusin", see);
  }, []);
  useEffect(() => {
    const back = was.current && !under;
    was.current = under;
    if (!back) return;
    const id = setTimeout(() => {
      const e = place.current;
      if (e?.isConnected && document.activeElement === document.body && !e.matches("input, textarea, [contenteditable]")) e.focus({ preventScroll: true });
    });
    return () => clearTimeout(id);
  }, [under]);
  return <View ref={el} style={styles.fill} aria-hidden={under || undefined}>{children}</View>;
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
