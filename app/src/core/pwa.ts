// The web app is installable: the manifest, icons and theme colors go into the page's head, and the service worker (public/sw.js,
// which shows the offline page when there is no network) is registered at the app's base path, so its scope is the whole app.
// Done here rather than in the page template, so the links carry the base path (memrd serves the app at /, memr.io at /app)
// and the template stays Expo's own (memr.io's style-src allows its reset block by hash).
import { Platform } from "react-native";
import { themes } from "../ui/theme";

const BASE = (process.env.EXPO_BASE_URL ?? "").replace(/\/$/, "");

/** The browser's own bar takes the color of the app's top edge: the header of a wide window, the page itself in the phone's look. */
export function barColor(edge: "surface" | "page"): void {
  if (Platform.OS !== "web" || typeof document === "undefined") return;
  for (const m of document.querySelectorAll<HTMLMetaElement>("meta[name=theme-color]")) m.content = themes[m.media.includes("dark") ? "dark" : "light"][edge];
}

export function installable(): void {
  if (Platform.OS !== "web" || typeof document === "undefined") return;
  const head = document.head;
  const add = (tag: "link" | "meta", attrs: Record<string, string>) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    head.appendChild(el);
  };
  add("link", { rel: "manifest", href: `${BASE}/manifest.webmanifest` });
  add("link", { rel: "icon", type: "image/svg+xml", href: `${BASE}/logo.svg` });
  add("link", { rel: "apple-touch-icon", href: `${BASE}/apple-touch-icon.png` });
  add("meta", { name: "theme-color", content: themes.light.surface, media: "(prefers-color-scheme: light)" });
  add("meta", { name: "theme-color", content: themes.dark.surface, media: "(prefers-color-scheme: dark)" });
  add("meta", { name: "apple-mobile-web-app-capable", content: "yes" });
  add("meta", { name: "apple-mobile-web-app-title", content: "memr" });
  const nav = globalThis.navigator;
  if (!globalThis.isSecureContext || !nav || !("serviceWorker" in nav)) return;
  const register = () => void nav.serviceWorker.register(`${BASE}/sw.js`, { scope: `${BASE}/` }).catch(() => { /* the app works without it */ });
  if (document.readyState === "complete") register();
  else globalThis.addEventListener("load", register, { once: true });
}
