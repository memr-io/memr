// Small shared pieces: segmented control, chips, tags, buttons, section headings.
import Library, { type SegmentedControlProps } from "@react-native-segmented-control/segmented-control";
import { Link } from "expo-router";
import type { ComponentType, ReactNode } from "react";
import { Linking, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { cap, isPageKind, whoColor, type EventExtra } from "../core/shared";
import { useReducedMotion } from "./motion";
import { radius, size, useTheme } from "./theme";

// The library's typings declare a class built from a NativeMethods mixin, which React 19's JSX types reject.
const SegmentedControl = Library as unknown as ComponentType<SegmentedControlProps>;

/** A segmented control (@react-native-segmented-control): the system's own on iOS, the library's look-alike on Android and
 * the web, where each segment is a button that reports aria-selected. */
export function Seg<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  const t = useTheme();
  const reduce = useReducedMotion();
  const at = options.findIndex(([v]) => v === value);
  return (
    // as wide as its options want (80 each), never wider than the line it is on: a phone fits five
    <View role="group" aria-label={label} style={{ width: "100%", maxWidth: options.length * 80 }}>
      {/* Off iOS the library slides its thumb over 300 ms and cannot be told not to; with reduced motion a new key per
          choice draws it afresh, already in place. On iOS it is the system control, which follows the setting itself. */}
      <SegmentedControl key={reduce && Platform.OS !== "ios" ? at : undefined} values={options.map(([, text]) => text)} selectedIndex={at < 0 ? undefined : at}
        onChange={(e) => onChange(options[e.nativeEvent.selectedSegmentIndex][0])}
        backgroundColor={t.grid} tintColor={t.surface} fontStyle={{ color: t.ink2, fontSize: size.small }} activeFontStyle={{ color: t.ink, fontSize: size.small, fontWeight: "600" }}
        style={{ width: "100%", height: 30 }} />
    </View>
  );
}

export function Chip({ text, on, onPress, count }: { text: string; on?: boolean; onPress?: () => void; count?: number }) {
  const t = useTheme();
  return (
    <Pressable role="button" aria-pressed={on} onPress={onPress} style={[styles.chip, { borderColor: on ? t.accent : t.grid, backgroundColor: on ? t.accent : "transparent" }]}>
      <Text style={{ color: on ? t.page : t.ink2, fontSize: size.small }}>{text}{count != null ? ` ${count}` : ""}</Text>
    </Pressable>
  );
}

export function WhoTag({ name }: { name: string }) {
  const c = useTheme().who[whoColor(name)];
  return <Text style={[styles.tag, { color: c, borderColor: c }]}>{cap(name)}</Text>;
}

export function Tag({ text, tone }: { text: string; tone?: "danger" | "muted" | "accent" }) {
  const t = useTheme();
  const color = tone === "danger" ? t.danger : tone === "accent" ? t.accent : t.muted;
  return <Text style={[styles.tag, { color, borderColor: t.grid }]}>{text}</Text>;
}

/** A button. `label` names it for screen readers when the visible text alone does not (an arrow, say). */
export function Btn({ text, label, onPress, tone, disabled }: { text: string; label?: string; onPress: () => void; tone?: "primary" | "danger"; disabled?: boolean }) {
  const t = useTheme();
  const bg = tone === "primary" ? t.accent : "transparent";
  const fg = tone === "primary" ? t.page : tone === "danger" ? t.danger : t.ink;
  return (
    <Pressable role="button" aria-label={label} onPress={onPress} disabled={disabled} style={[styles.btn, { backgroundColor: bg, borderColor: tone === "primary" ? t.accent : t.grid, opacity: disabled ? 0.5 : 1 }]}>
      <Text style={{ color: fg, fontSize: size.small }}>{text}</Text>
    </Pressable>
  );
}

export function Group({ title, count, hint }: { title: string; count?: number; hint?: string }) {
  const t = useTheme();
  return (
    <Text role="heading" aria-level={3} style={[styles.group, { color: t.ink2 }]}>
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

const styles = StyleSheet.create({
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  tag: { borderWidth: 1, borderRadius: radius, paddingHorizontal: 5, fontSize: 12 },
  btn: { borderWidth: 1, borderRadius: radius, paddingHorizontal: 10, paddingVertical: 4 },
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
