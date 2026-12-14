// Design tokens (light and dark). Lane colors are the validated categorical palette.
import { useColorScheme } from "react-native";

// pageAlt and accentSoft are the style guide's --bg-alt and --accent-soft (memr design style guide, section 2).
const light = {
  dark: false, page: "#f6f1e7", pageAlt: "#ede6d6", surface: "#fcf9f2", raised: "#fcf9f2", ink: "#2a2620", ink2: "#5c5546", muted: "#7a7260",
  grid: "#ddd4c0", axis: "#c4b9a0", accent: "#2f5d4a", accentSoft: "#dfe9e1", danger: "#a3402f", notice: "#f6e7c6", trunk: "#5c5546",
  lanes: { life: "#5b7a8c", home: "#eb6834", education: "#1baf7a", career: "#eda100", relationship: "#e87ba4", band: "#008300", travel: "#7a5c3e", other: "#e34948" } as Record<string, string>,
};
export type Theme = typeof light;
const dark: Theme = {
  dark: true, page: "#16140f", pageAlt: "#1d1a13", surface: "#1d1a13", raised: "#26221a", ink: "#ebe4d3", ink2: "#cbc2ab", muted: "#a39b86",
  grid: "#443d2d", axis: "#574f3c", accent: "#7fb89d", accentSoft: "#2a2c21", danger: "#ff8a75", notice: "#3a2e16", trunk: "#cbc2ab",
  lanes: { life: "#8fb0c4", home: "#cf6a3a", education: "#199e70", career: "#c98500", relationship: "#c9708f", band: "#8fae6a", travel: "#c49a6c", other: "#e66767" },
};

export const radius = 4;
export const size = { body: 15, small: 13, title: 20 };

export function useTheme(): Theme { return useColorScheme() === "dark" ? dark : light; }
