// Views of one screen that all stay drawn, one on show: changing between them only changes which one is seen, so it is as quick as the
// tap, and each is where it was left. The hidden ones keep their size (a graph is laid out by its width) and are out of reach of a
// finger and a screen reader.
import type { ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";

// a browser takes this off the page for the keyboard, a screen reader and its search too
const HIDDEN = { visibility: "hidden" } as object;

export function KeptViews<T extends string>({ on, views }: { on: T; views: [T, ReactNode][] }) {
  return (
    <View style={{ flex: 1 }}>
      {views.map(([v, body]) => body == null ? null : (
        <View key={v} style={[StyleSheet.absoluteFill, { opacity: v === on ? 1 : 0, zIndex: v === on ? 1 : 0 }, Platform.OS === "web" && v !== on ? HIDDEN : null]} pointerEvents={v === on ? "auto" : "none"}
          accessibilityElementsHidden={v !== on} importantForAccessibility={v === on ? "auto" : "no-hide-descendants"}>{body}</View>
      ))}
    </View>
  );
}
