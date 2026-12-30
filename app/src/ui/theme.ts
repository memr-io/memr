// Design tokens (light and dark). Lane colors are the validated categorical palette. The rules behind them (contrast,
// sizes, motion) are memr's design style guide.
import { Platform, useColorScheme } from "react-native";
import { narrow } from "./layout";

// pageAlt and accentSoft are the style guide's --bg-alt and --accent-soft (memr design style guide, section 2).
const light = {
  dark: false, page: "#f6f1e7", pageAlt: "#ede6d6", surface: "#fcf9f2", raised: "#fcf9f2", ink: "#2a2620", ink2: "#5c5546", muted: "#7a7260",
  grid: "#ddd4c0", axis: "#c4b9a0", accent: "#2f5d4a", accentSoft: "#dfe9e1", danger: "#a3402f", notice: "#f6e7c6", trunk: "#5c5546",
  lanes: { life: "#5b7a8c", home: "#eb6834", education: "#1baf7a", career: "#eda100", relationship: "#e87ba4", band: "#008300", travel: "#7a5c3e", other: "#e34948" } as Record<string, string>,
  // Colors for custom lanes given none: 3:1 or more against the page, card and raised surfaces (graphic contrast).
  newLanes: ["#7b61c9", "#29998b", "#c0392b", "#3b82c4", "#b5651d", "#8e44ad", "#d6336c", "#4d8f3a"],
  // The "who" tags on to-dos (text and border): 4.5:1 or more on the page and card.
  who: ["#2f6f8f", "#8f4f2f", "#47733a", "#7f3f6f", "#6f6a2f", "#3f5f9f"],
  scrim: "rgba(0,0,0,0.35)",
};
export type Theme = typeof light;
const dark: Theme = {
  dark: true, page: "#16140f", pageAlt: "#1d1a13", surface: "#1d1a13", raised: "#26221a", ink: "#ebe4d3", ink2: "#cbc2ab", muted: "#a39b86",
  grid: "#443d2d", axis: "#574f3c", accent: "#7fb89d", accentSoft: "#2a2c21", danger: "#ff8a75", notice: "#3a2e16", trunk: "#cbc2ab",
  lanes: { life: "#8fb0c4", home: "#cf6a3a", education: "#199e70", career: "#c98500", relationship: "#c9708f", band: "#8fae6a", travel: "#c49a6c", other: "#e66767" },
  // The same hues, lighter where the light ones fell under the same minimums on the dark surfaces.
  newLanes: ["#7b61c9", "#2a9d8f", "#c43a2c", "#3b82c4", "#b5651d", "#994db9", "#d6336c", "#4d8f3a"],
  who: ["#3e93bd", "#c5774f", "#5e974b", "#ba74a9", "#938c3e", "#6b89c4"],
  scrim: "rgba(0,0,0,0.55)",
};

export const radius = 4;
// input: text the person types into a field. 16 or more, or iPhone Safari zooms the page in when a field is tapped (and stays zoomed).
// A phone app's text is read at arm's length and has no window to widen: its body text and titles are a step larger.
// A narrow browser window has the phone app's look, and its sizes.
const big = () => Platform.OS !== "web" || narrow();
export const size = { get body() { return big() ? 16 : 15; }, small: 13, get title() { return big() ? 26 : 20; }, input: 16 };

export function useTheme(): Theme { return useColorScheme() === "dark" ? dark : light; }

/** Both themes, for code that runs outside a component (the page's theme-color). */
export const themes = { light, dark };
