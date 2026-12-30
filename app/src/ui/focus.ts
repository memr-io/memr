// One keyboard focus ring for the web app (memr's design style guide, section 6): 2px in the accent color, 2px off the
// element, on whatever the keyboard reaches (links, buttons, fields, rows). react-native-web leaves focus to the browser's
// default ring. The rule goes in through a constructed stylesheet, which a style-src policy without 'unsafe-inline' allows.
import { Platform } from "react-native";
import { themes } from "./theme";

export const FOCUS_CSS = `:focus-visible { outline: 2px solid ${themes.light.accent}; outline-offset: 2px; }
@media (prefers-color-scheme: dark) { :focus-visible { outline-color: ${themes.dark.accent}; } }`;

/** What shows past the page's ends when it is pulled: the page's color, not the browser's white. */
const PAGE_CSS = `html { background-color: ${themes.light.page}; }
@media (prefers-color-scheme: dark) { html { background-color: ${themes.dark.page}; } }`;

export function focusRing(): void {
  if (Platform.OS !== "web" || typeof document === "undefined" || typeof CSSStyleSheet === "undefined") return;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`${FOCUS_CSS}\n${PAGE_CSS}`);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  } catch { /* an old browser keeps its own ring */ }
}
