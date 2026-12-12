// A browser <select> styled like the app's inputs. It is a DOM element, not a React Native view, so it needs plain CSS:
// React Native keys like paddingHorizontal mean nothing to it, and the `font` shorthand would wipe out fontSize and take its
// parent's font instead (the header renders as an h1: a 32px serif). The family is react-native-web's own for Text.
import { StyleSheet, type StyleProp, type ViewStyle } from "react-native";

export const WEB_FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

export function webSelectStyle(look: StyleProp<ViewStyle>, fontSize: number, padding = "6px 10px"): Record<string, unknown> {
  const f = StyleSheet.flatten(look) as Record<string, unknown>;
  return {
    borderWidth: f.borderWidth, borderStyle: "solid", borderRadius: f.borderRadius, borderColor: f.borderColor, color: f.color,
    backgroundColor: f.backgroundColor, padding, fontFamily: WEB_FONT, fontSize, fontWeight: "normal", minWidth: 0,
  };
}
