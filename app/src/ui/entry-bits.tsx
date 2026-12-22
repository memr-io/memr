// Pieces the event and entry pages share: the lane chip, event rows, "Mentioned in", the trail, provenance.
import { Link } from "expo-router";
import { StyleSheet, Text, View } from "react-native";
import { inOrder } from "../core/event-order";
import { laneLook, useLanes } from "../core/lanes";
import { entryPath } from "../core/markdown";
import { cap, describeDates, plain, type Backlink, type EventSummary } from "../core/shared";
import { useRouter } from "expo-router";
import { Btn, Group, Meta, PressRow, ROW } from "./bits";
import { EventRow } from "./EventRow";
import { usePhone } from "./phone";
import { useNewestFirst } from "./event-order";
import { radius, size, useTheme } from "./theme";

export function LaneChip({ lane }: { lane: string }) {
  const t = useTheme();
  const look = laneLook(useLanes(), lane, t);
  return <Text style={[styles.chip, { borderColor: look.color, color: t.ink }]}><Text style={{ color: look.color }}>● </Text>{look.label}</Text>;
}

/** A titled list of events with a button for its order (once there are two to order). `list`: which kind of list this is, as
 *  each remembers its own order. `events` come oldest first. */
export function EventList({ title, list, events }: { title: string; list: "on-timeline" | "inside"; events: EventSummary[] }) {
  const [newestFirst, flip] = useNewestFirst(list);
  return (
    <View>
      <View style={styles.head}>
        <Group title={title} />
        {events.length > 1 ? <Btn text={newestFirst ? "Newest first ⇅" : "Oldest first ⇅"} onPress={flip} /> : null}
      </View>
      {events.length ? <EventRows label={title} events={inOrder(events, newestFirst)} /> : <Meta>Nothing yet.</Meta>}
    </View>
  );
}

function EventRows({ label, events }: { label: string; events: EventSummary[] }) {
  const t = useTheme();
  if (usePhone()) return <View role="list" aria-label={label}>{events.map((e) => <EventRow key={e.id} e={e} />)}</View>;
  return (
    <View role="list" aria-label={label}>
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
  const router = useRouter();
  const phone = usePhone();
  if (!items?.length) return null;
  if (phone) {
    return (
      <View role="list">
        <Group title="Mentioned in" />
        {items.map((b) => (
          <PressRow key={b.id} onPress={() => router.push(entryPath(b.kind, b.id) as never)} style={{ gap: 1 }}>
            <Text style={{ color: t.ink, fontSize: size.body }}>{plain(b.title)}</Text>
            <Text style={{ color: t.muted, fontSize: size.small }}>{b.kind === "todo" ? "To-do" : cap(b.kind)}</Text>
          </PressRow>
        ))}
      </View>
    );
  }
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
  const phone = usePhone();
  if (!items.length) return null;
  return (
    <View role="navigation" aria-label={label} style={{ flexDirection: "row", flexWrap: "wrap" }}>
      {items.map((a, i) => (
        <Text key={a.id} style={{ color: t.muted, fontSize: 13, paddingVertical: 4 * Number(phone) }}>{i ? " › " : ""}<Link href={entryPath(a.kind, a.id) as never} style={{ color: t.accent }}>{plain(a.name)}</Link></Text>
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
  head: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: 8 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 2, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "transparent" },
  notice: { padding: 10, borderRadius: radius, gap: 6, flexDirection: "row", flexWrap: "wrap", alignItems: "center" },
});
