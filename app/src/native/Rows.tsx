// The pieces of a page of facts, settings or people in the phone app: rows in rounded groups, figures as tiles, and a long list whose
// rows draw as they scroll into view.
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { FlatList, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PressRow } from "../ui/bits";
import { Busy } from "../ui/Busy";
import { NotLoaded } from "../ui/NotLoaded";
import { Chevron, OutIcon } from "../ui/icons";
import { touch, type Action, type MenuAction } from "../ui/phone";
import { PhoneHeader, useRefresh } from "../ui/PhoneScreen.native";
import { size, useTheme } from "../ui/theme";

/** Rows on one rounded ground, a line between them; a heading over it and a sentence under it. */
export function RowGroup({ title, foot, children }: { title?: string; foot?: ReactNode; children: ReactNode }) {
  const t = useTheme();
  const rows = Children.toArray(children).filter(isValidElement);
  return (
    <View style={{ gap: 6, marginTop: title ? 8 : 4 }}>
      {title ? <Text role="heading" style={{ color: t.ink2, fontSize: 15, fontWeight: "600", paddingHorizontal: 4 }}>{title}</Text> : null}
      {rows.length ? (
        <View role="list" aria-label={title} style={[styles.group, { backgroundColor: t.surface }]}>
          {rows.map((r, i) => <View key={r.key ?? i} role="listitem">{i ? <View style={{ height: StyleSheet.hairlineWidth, marginLeft: touch.pad, backgroundColor: t.grid }} /> : null}{r}</View>)}
        </View>
      ) : null}
      {foot ? <Text style={{ color: t.muted, fontSize: size.small, lineHeight: 18, paddingHorizontal: 4 }}>{foot}</Text> : null}
    </View>
  );
}

/** One row: words, maybe more under them, and at the end a value, a control, or the arrow of what it opens. `act`: a tap does something
 *  rather than opening a page, so its words are in the accent color (or red) and there is no arrow. `menu`: what is around it opens on a tap. `color`: a dot before the words. */
export function Row({ text, sub, value, right, onPress, act, danger, out, menu, disabled, color }: { text: string; color?: string; sub?: ReactNode; value?: string; right?: ReactNode; onPress?: () => void; act?: boolean; danger?: boolean; out?: boolean; menu?: boolean; disabled?: boolean }) {
  const t = useTheme();
  const body = (pressed: boolean) => (
    <View style={[styles.row, { backgroundColor: pressed ? t.pageAlt : "transparent", opacity: disabled ? 0.45 : 1 }]}>
      {color ? <View style={[styles.dot, { backgroundColor: color }]} /> : null}
      <View style={{ flexGrow: 1, flexShrink: 1, gap: 2 }}>
        <Text style={{ color: danger ? t.danger : act ? t.accent : t.ink, fontSize: size.body }}>{text}</Text>
        {typeof sub === "string" ? <Text style={{ color: t.muted, fontSize: size.small, lineHeight: 18 }}>{sub}</Text> : sub}
      </View>
      {value != null ? <Text selectable={!onPress && !menu} style={{ color: t.muted, fontSize: size.body, flexShrink: sub ? 0 : 1, maxWidth: sub ? "45%" : "62%", textAlign: "right" }}>{value}</Text> : null}
      {right}
      {out ? <OutIcon size={18} color={t.muted} /> : (onPress && !act) || menu ? <Chevron size={18} color={t.muted} /> : null}
    </View>
  );
  if (!onPress) return menu ? <View accessible role="button" aria-label={value ? `${text}: ${value}` : text}>{body(false)}</View> : body(false);
  return <Pressable role={act ? "button" : "link"} disabled={disabled} onPress={onPress} unstable_pressDelay={60}>{({ pressed }) => body(pressed)}</Pressable>;
}

/** A few numbers that matter, two to a line. */
export function Tiles({ label, items }: { label: string; items: [string, string][] }) {
  const t = useTheme();
  return (
    <View role="group" aria-label={label} style={styles.tiles}>
      {items.map(([name, value]) => (
        <View key={name} accessible aria-label={`${name}: ${value}`} style={[styles.tile, { backgroundColor: t.surface }]}>
          <Text style={{ color: t.ink, fontSize: 24, fontWeight: "700", fontVariant: ["tabular-nums"] }} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
          <Text style={{ color: t.muted, fontSize: size.small }}>{name}</Text>
        </View>
      ))}
    </View>
  );
}

/** A row of a long list: a name, facts under it, and marks after the name. */
export function ItemRow({ title, facts, marks, right, onPress }: { title: string; facts?: (string | null | false | undefined)[]; marks?: ReactNode; right?: ReactNode; onPress?: () => void }) {
  const t = useTheme();
  const line = (facts ?? []).filter(Boolean).join(" · "), sub = line && line[0].toUpperCase() + line.slice(1);
  const body = (
    <View style={[styles.item, { borderBottomColor: t.grid }]}>
      <View style={{ flex: 1, gap: 3 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <Text style={{ color: t.ink, fontSize: size.body, flexShrink: 1 }}>{title}</Text>{marks}
        </View>
        {sub ? <Text style={{ color: t.muted, fontSize: size.small, lineHeight: 18 }}>{sub}</Text> : null}
      </View>
      {right}
      {onPress ? <Chevron size={18} color={t.muted} /> : null}
    </View>
  );
  return onPress ? <PressRow onPress={onPress} style={{ paddingVertical: 0 }}>{body}</PressRow> : body;
}

/** A page that is one long list. `data` undefined: it is still on its way (or `error` says why it is not). */
export function ListPage<T>({ title, data, keyOf, row, top, empty, error, onRetry, actions, menu }: {
  title: string; data: T[] | undefined; keyOf: (x: T, i: number) => string; row: (x: T) => ReactElement; top?: ReactElement; empty: string; error?: string; onRetry?: () => void; actions?: Action[]; menu?: MenuAction[];
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const refresh = useRefresh();
  return (
    <>
      <PhoneHeader title={title} actions={actions} menu={menu} />
      <FlatList data={data ?? []} keyExtractor={keyOf} renderItem={({ item }) => row(item)} refreshControl={refresh as never} contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" initialNumToRender={14} windowSize={9}
        contentContainerStyle={{ paddingHorizontal: touch.pad, paddingTop: 4, paddingBottom: 24 + (Platform.OS === "android" ? insets.bottom : 0) }}
        ListHeaderComponent={top ? <View style={{ gap: 12, paddingBottom: 6 }}>{top}</View> : undefined}
        ListEmptyComponent={error ? <Failed text={error} onRetry={onRetry ?? (() => {})} /> : !data ? <Busy /> : <Text style={{ color: t.muted, fontSize: 16, textAlign: "center", paddingTop: 48 }}>{empty}</Text>} />
    </>
  );
}

/** What could not be read, and a way to try again. */
export function Failed({ text, onRetry }: { text: string; onRetry: () => void }) {
  return <NotLoaded error={new Error(text)} onRetry={onRetry} />;
}

const styles = StyleSheet.create({
  group: { borderRadius: 12, borderCurve: "continuous", overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 50, paddingVertical: 10, paddingLeft: touch.pad, paddingRight: 14 },
  dot: { width: 14, height: 14, borderRadius: 7 },
  tiles: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tile: { flexGrow: 1, flexBasis: "40%", borderRadius: 12, borderCurve: "continuous", paddingHorizontal: 14, paddingVertical: 12, gap: 2 },
  item: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 60, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
});
