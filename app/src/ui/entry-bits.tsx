// Pieces the event and entry pages share: the lane chip, event rows, "Mentioned in", the trail, provenance.
import { Link } from "expo-router";
import { StyleSheet, Text, View } from "react-native";
import { laneLook, useLanes } from "../core/lanes";
import { entryPath } from "../core/markdown";
import { describeDates, plain, type Backlink, type EventSummary } from "../core/shared";
import { Group, Meta, ROW } from "./bits";
import { radius, size, useTheme } from "./theme";

export function LaneChip({ lane }: { lane: string }) {
  const t = useTheme();
  const look = laneLook(useLanes(), lane, t);
  return <Text style={[styles.chip, { borderColor: look.color, color: t.ink }]}><Text style={{ color: look.color }}>● </Text>{look.label}</Text>;
}

export function EventRows({ events }: { events: EventSummary[] }) {
  const t = useTheme();
  return (
    <View role="list">
      {events.map((e) => (
        <View role="listitem" key={e.id} style={[styles.row, { borderBottomColor: t.grid }]}>
          <LaneChip lane={e.lane} />
          <Link href={entryPath("event", e.id) as never} {...ROW} style={{ color: t.ink, fontSize: size.body, flexShrink: 1 }}>{plain(e.title)}</Link>
          <Meta>{describeDates(e)}</Meta>
        </View>
      ))}
    </View>
  );
}

export function Backlinks({ items }: { items: Backlink[] }) {
  const t = useTheme();
  if (!items?.length) return null;
  return (
    <View>
      <Group title="Mentioned in" />
      {items.map((b) => (
        <View key={b.id} style={styles.row}>
          <Meta>{b.kind}</Meta>
          <Link href={entryPath(b.kind, b.id) as never} style={{ color: t.accent, fontSize: size.body }}>{plain(b.title)}</Link>
        </View>
      ))}
    </View>
  );
}

export function Trail({ items, label }: { items: { id: string; name: string; kind: string }[]; label: string }) {
  const t = useTheme();
  if (!items.length) return null;
  return (
    <View role="navigation" aria-label={label} style={{ flexDirection: "row", flexWrap: "wrap" }}>
      {items.map((a, i) => (
        <Text key={a.id} style={{ color: t.muted, fontSize: 13 }}>{i ? " › " : ""}<Link href={entryPath(a.kind, a.id) as never} style={{ color: t.accent }}>{plain(a.name)}</Link></Text>
      ))}
    </View>
  );
}

export function Notice({ children }: { children: React.ReactNode }) {
  const t = useTheme();
  return <View style={[styles.notice, { backgroundColor: t.notice }]}>{children}</View>;
}

const styles = StyleSheet.create({
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, fontSize: 12, alignSelf: "flex-start" },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 2, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "transparent" },
  notice: { padding: 10, borderRadius: radius, gap: 6, flexDirection: "row", flexWrap: "wrap", alignItems: "center" },
});
