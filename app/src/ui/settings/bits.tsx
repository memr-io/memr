// Small pieces the settings tabs share: a heading, a paragraph, a hint, a result line and a box of text to copy.
import { useState, type ReactNode } from "react";
import { Platform, Pressable, Share, StyleSheet, Text } from "react-native";
import { radius, size, useTheme } from "../theme";

export function H({ children }: { children: ReactNode }) {
  const t = useTheme();
  return <Text role="heading" aria-level={3} style={{ color: t.ink, fontWeight: "600", fontSize: size.body, marginTop: 8 }}>{children}</Text>;
}
export function P({ children, tone }: { children: ReactNode; tone?: "hint" | "error" | "ok" }) {
  const t = useTheme();
  const color = tone === "hint" ? t.muted : tone === "error" ? t.danger : tone === "ok" ? t.accent : t.ink;
  return <Text style={{ color, fontSize: tone === "hint" ? size.small : size.body }}>{children}</Text>;
}
export function Result({ text, error }: { text: string; error?: boolean }) {
  return text ? <Text role={error ? "alert" : "status"}><P tone={error ? "error" : "ok"}>{text}</P></Text> : null;
}

/** Text to copy: a tap copies it on the web, and on a phone opens the system's share sheet, which copies too. */
export function Copy({ text, label }: { text: string; label: string }) {
  const t = useTheme();
  const [said, setSaid] = useState("");
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setSaid("Copied."); }
    catch { setSaid("Select the text and copy it by hand."); }
  };
  return (
    <>
      <Pressable role="button" aria-label={`Copy ${label}`} onPress={Platform.OS === "web" ? () => void copy() : () => void Share.share({ message: text })}
        style={[styles.box, { borderColor: t.grid, backgroundColor: t.surface }]}>
        <Text selectable style={{ color: t.ink, fontFamily: "monospace", fontSize: size.small }}>{text}</Text>
      </Pressable>
      {said ? <Text role="status" style={{ color: t.muted, fontSize: size.small }}>{said}</Text> : null}
    </>
  );
}

export const Cmd = ({ text }: { text: string }) => {
  const t = useTheme();
  return <Text selectable style={[styles.box, { borderColor: t.grid, backgroundColor: t.surface, color: t.ink, fontFamily: "monospace", fontSize: size.small }]}>{text}</Text>;
};

export const msg = (e: unknown) => (e && typeof e === "object" && "problems" in e ? (e as { problems: string[] }).problems.join("; ") : (e as Error).message);

const styles = StyleSheet.create({ box: { borderWidth: 1, borderRadius: radius, padding: 8 } });
