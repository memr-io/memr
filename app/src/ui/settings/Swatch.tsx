import { createElement } from "react";
import { Platform, View } from "react-native";
import { radius, useTheme } from "../theme";

/** A color well: the browser's color picker on the web, a swatch elsewhere. */
export function Swatch({ color, label, onPick }: { color: string; label: string; onPick: (c: string) => void }) {
  const t = useTheme();
  if (Platform.OS !== "web") return <View aria-label={label} style={{ width: 24, height: 24, borderRadius: radius, backgroundColor: color }} />;
  return createElement("input", {
    type: "color", value: color, "aria-label": label,
    onChange: (e: { target: { value: string } }) => onPick(e.target.value),
    style: { width: 32, height: 28, padding: 0, border: `1px solid ${t.grid}`, borderRadius: radius, background: "transparent" },
  });
}
