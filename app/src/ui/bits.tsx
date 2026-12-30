// Small shared pieces: segmented control, chips, tags, buttons, section headings.
import Library, { type SegmentedControlProps } from "@react-native-segmented-control/segmented-control";
import { Link } from "expo-router";
import { startTransition, useEffect, useState, type ComponentType, type ReactNode } from "react";
import { Linking, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { cap, isPageKind, whoColor, type EventExtra } from "../core/shared";
import { useReducedMotion } from "./motion";
import { touch, usePhone } from "./phone";
import { radius, size, useTheme } from "./theme";

// The library's typings declare a class built from a NativeMethods mixin, which React 19's JSX types reject.
const SegmentedControl = Library as unknown as ComponentType<SegmentedControlProps>;

/** A segmented control (@react-native-segmented-control): the system's own on iOS, the library's look-alike on Android and
 * the web, where each segment is a button that reports aria-selected. */
export function Seg<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  const t = useTheme();
  const reduce = useReducedMotion();
  const phone = usePhone();
  // On a phone the segment moves with the tap, on its own; what it switches follows in a transition, however long that takes to draw.
  const [tapped, setTapped] = useState<T | null>(null);
  useEffect(() => setTapped(null), [value]);
  const at = options.findIndex(([v]) => v === (tapped ?? value));
  const pick = (v: T) => {
    if (!phone) return onChange(v);
    setTapped(v);
    startTransition(() => onChange(v));
  };
  return (
    // as wide as its options want (80 each), never wider than the line it is on: a phone fits five (its app fills the line)
    <View role="group" aria-label={label} style={{ width: "100%", maxWidth: phone ? undefined : options.length * 80 }}>
      {/* Off iOS the library slides its thumb over 300 ms and cannot be told not to; with reduced motion a new key per
          choice draws it afresh, already in place. On iOS it is the system control, which follows the setting itself, and draws
          its own rounded track: a background color there fills the square box behind it. */}
      <SegmentedControl key={reduce && Platform.OS !== "ios" ? at : undefined} values={options.map(([, text]) => text)} selectedIndex={at < 0 ? undefined : at}
        onChange={(e) => pick(options[e.nativeEvent.selectedSegmentIndex][0])}
        backgroundColor={Platform.OS === "ios" ? undefined : t.grid} tintColor={t.surface} fontStyle={{ color: t.ink2, fontSize: size.small }} activeFontStyle={{ color: t.ink, fontSize: size.small, fontWeight: "600" }}
        style={{ width: "100%", height: phone ? 34 : 30 }} />
    </View>
  );
}

export function Chip({ text, on, onPress, count }: { text: string; on?: boolean; onPress?: () => void; count?: number }) {
  const t = useTheme();
  if (usePhone()) {
    return (
      <Pressable role="button" aria-pressed={on} onPress={onPress} hitSlop={4} style={({ pressed }) => [styles.phoneChip, { backgroundColor: on ? t.accent : t.pageAlt, opacity: pressed ? 0.6 : 1 }]}>
        <Text style={{ color: on ? t.page : t.ink2, fontSize: 15, fontWeight: on ? "600" : "400" }}>{text}{count != null ? <Text style={{ color: on ? t.page : t.muted }}>  {count}</Text> : null}</Text>
      </Pressable>
    );
  }
  return (
    <Pressable role="button" aria-pressed={on} onPress={onPress} style={[styles.chip, { borderColor: on ? t.accent : t.grid, backgroundColor: on ? t.accent : "transparent" }]}>
      <Text style={{ color: on ? t.page : t.ink2, fontSize: size.small }}>{text}{count != null ? ` ${count}` : ""}</Text>
    </Pressable>
  );
}

export function WhoTag({ name }: { name: string }) {
  const c = useTheme().who[whoColor(name)];
  if (usePhone()) return <Text style={{ color: c, fontSize: size.small, fontWeight: "500" }}>{cap(name)}</Text>;
  return <Text style={[styles.tag, { color: c, borderColor: c }]}>{cap(name)}</Text>;
}

export function Tag({ text, tone }: { text: string; tone?: "danger" | "muted" | "accent" }) {
  const t = useTheme();
  const color = tone === "danger" ? t.danger : tone === "accent" ? t.accent : t.muted;
  // words on a quiet ground rather than one more outlined box
  if (usePhone()) return <Text style={[styles.phoneTag, { color, backgroundColor: t.pageAlt }]}>{text}</Text>;
  return <Text style={[styles.tag, { color, borderColor: t.grid }]}>{text}</Text>;
}

/** A button. `label` names it for screen readers when the visible text alone does not (an arrow, say). */
export function Btn({ text, label, onPress, tone, disabled }: { text: string; label?: string; onPress: () => void; tone?: "primary" | "danger"; disabled?: boolean }) {
  const t = useTheme();
  const bg = tone === "primary" ? t.accent : "transparent";
  const fg = tone === "primary" ? t.page : tone === "danger" ? t.danger : t.ink;
  // a phone's: filled, tall enough for a thumb, and it answers the finger as it lands
  if (usePhone()) {
    return (
      <Pressable role="button" aria-label={label} onPress={onPress} disabled={disabled} hitSlop={4} pressRetentionOffset={16}
        style={({ pressed }) => [styles.phoneBtn, { backgroundColor: tone === "primary" ? t.accent : t.pageAlt, opacity: disabled ? 0.45 : pressed ? 0.7 : 1, transform: [{ scale: pressed ? 0.97 : 1 }] }]}>
        <Text style={{ color: tone ? fg : t.accent, fontSize: 15, fontWeight: "600" }}>{text}</Text>
      </Pressable>
    );
  }
  return (
    <Pressable role="button" aria-label={label} onPress={onPress} disabled={disabled} style={[styles.btn, { backgroundColor: bg, borderColor: tone === "primary" ? t.accent : t.grid, opacity: disabled ? 0.5 : 1 }]}>
      <Text style={{ color: fg, fontSize: size.small }}>{text}</Text>
    </Pressable>
  );
}

export function Group({ title, count, hint }: { title: string; count?: number; hint?: string }) {
  const t = useTheme();
  return (
    <Text role="heading" aria-level={3} style={[styles.group, { color: t.ink2 }, usePhone() && styles.phoneGroup]}>
      {title}{count != null ? <Text style={{ color: t.muted }}>  {count}</Text> : null}{hint ? <Text style={{ color: t.muted, fontWeight: "400" }}>  {hint}</Text> : null}
    </Text>
  );
}

/** Marks a list row's title on the web, so the up and down arrows move between rows (see Shell). */
export const ROW = Platform.OS === "web" ? ({ dataSet: { row: "1" } } as object) : {};

/** An entry's title as a link: pages open as pages, everything else as an entry. `row`: it is the title of a list row. */
export function EntryLink({ id, kind, children, strong, row }: { id: string; kind?: string; children: ReactNode; strong?: boolean; row?: boolean }) {
  const t = useTheme();
  const href = kind === "event" ? `/event/${encodeURIComponent(id)}` : kind && isPageKind(kind) ? `/notes/${encodeURIComponent(id)}` : `/entry/${encodeURIComponent(id)}`;
  return <Link href={href} {...(row ? ROW : {})} style={{ color: t.ink, fontSize: size.body, fontWeight: strong ? "600" : "400" }}>{children}</Link>;
}

export function Meta({ children }: { children: ReactNode }) {
  const t = useTheme();
  return <Text style={{ color: t.muted, fontSize: size.small }}>{children}</Text>;
}

/** A row of a list in the phone app that opens something: all of it takes the tap, and it lights up under the finger. */
export function PressRow({ onPress, label, children, style }: { onPress: () => void; label?: string; children: ReactNode; style?: object }) {
  const t = useTheme();
  return (
    <Pressable role="link" aria-label={label} onPress={onPress} unstable_pressDelay={60} {...ROW}
      style={({ pressed }) => [styles.pressRow, { backgroundColor: pressed ? t.pageAlt : "transparent" }, style]}>{children}</Pressable>
  );
}

const styles = StyleSheet.create({
  phoneChip: { borderRadius: 999, paddingHorizontal: 14, minHeight: 34, justifyContent: "center" },
  phoneTag: { borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2, fontSize: 12, overflow: "hidden" },
  phoneBtn: { borderRadius: touch.radius, paddingHorizontal: 14, minHeight: 38, alignItems: "center", justifyContent: "center" },
  // out to the screen's edges, so the light does not stop short of them
  pressRow: { marginHorizontal: -touch.pad, paddingHorizontal: touch.pad, paddingVertical: 10, minHeight: touch.target },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  tag: { borderWidth: 1, borderRadius: radius, paddingHorizontal: 5, fontSize: 12 },
  btn: { borderWidth: 1, borderRadius: radius, paddingHorizontal: 10, paddingVertical: 4 },
  phoneGroup: { fontSize: 17, textTransform: "none", letterSpacing: 0, marginTop: 16, marginBottom: 4 },
  group: { fontSize: size.small, fontWeight: "600", marginTop: 12, textTransform: "uppercase", letterSpacing: 0.5 },
});

/** The credit line under extra lines or suggestions, each credit linked when it has a URL. */
export function Credits({ credit }: { credit: EventExtra["credit"] }) {
  if (!credit.length) return null;
  return (
    <Meta>
      {credit.map((c, i) => {
        const sep = i ? " · " : "";
        if (!c.url) return <Text key={i}>{sep}{c.text}</Text>;
        const url = c.url;
        // react-native-web draws href/hrefAttrs as a real <a target="_blank" rel="noopener">; a phone opens the URL itself.
        const web = Platform.OS === "web" ? { href: url, hrefAttrs: { target: "_blank", rel: "noopener noreferrer" } } : {};
        return <Text key={i}>{sep}<Text role="link" {...(web as object)} onPress={Platform.OS === "web" ? undefined : () => void Linking.openURL(url)} style={{ textDecorationLine: "underline" }}>{c.text}</Text></Text>;
      })}
    </Meta>
  );
}
