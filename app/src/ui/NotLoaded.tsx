// What could not be read, and a way to try again. In the phone app it stands where the content would; where there is content from before
// (`over`), that stays and one line above it says it may be out of date ("bare": the line over something drawn empty, as a month is).
import { Pressable, Text, View } from "react-native";
import { errorText } from "../core/notes";
import { unreached } from "../lib/net.js";
import { Btn, Meta } from "./bits";
import { touch, usePhone } from "./phone";
import { size, useTheme } from "./theme";

export function NotLoaded({ error, onRetry, over = false }: { error: unknown; onRetry: () => void; over?: boolean | "bare" }) {
  const t = useTheme();
  if (!usePhone()) return <View style={{ gap: 6 }}><Meta>{errorText(error)}</Meta><Btn text="Retry" onPress={onRetry} /></View>;
  const alone = unreached(error);
  if (over) {
    return (
      <Pressable role="button" aria-label="Not up to date. Try again" onPress={onRetry} style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 8, minHeight: touch.target, opacity: pressed ? 0.5 : 1 })}>
        <Text style={{ flex: 1, color: t.muted, fontSize: size.small }}>{alone ? over === "bare" ? "No connection" : "No connection. This is from before." : errorText(error)}</Text>
        <Text style={{ color: t.accent, fontSize: size.small, fontWeight: "600" }}>Try again</Text>
      </Pressable>
    );
  }
  return (
    <View role="alert" style={{ alignItems: "center", gap: 6, paddingTop: 56, paddingHorizontal: 24 }}>
      <Text style={{ color: t.ink, fontSize: size.body, fontWeight: "600", textAlign: "center" }}>{alone ? "No connection" : "Couldn't load this"}</Text>
      <Text style={{ color: t.muted, fontSize: size.body, textAlign: "center", marginBottom: 10 }}>{alone ? "It loads by itself once you're back online." : errorText(error)}</Text>
      <Btn text="Try again" onPress={onRetry} />
    </View>
  );
}
