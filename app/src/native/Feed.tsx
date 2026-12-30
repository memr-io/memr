// The phone app's timeline list: the years as sticky headings over rows that draw as they scroll into view, so a life of a thousand
// events scrolls as easily as ten. What is coming up is on top. A strip of years beside it goes straight to any of them: FlashList rather
// than React Native's own list, which cannot go to a row it has not drawn yet when rows differ in height.
import { FlashList, type FlashListRef } from "@shopify/flash-list";
import { useScrollToTop } from "expo-router";
import { useMemo, useRef } from "react";
import { StyleSheet, Text, View } from "react-native";
import { byYear } from "../core/feed";
import type { EventSummary } from "../core/shared";
import { Busy } from "../ui/Busy";
import { EventRow } from "../ui/EventRow";
import { NotLoaded } from "../ui/NotLoaded";
import { touch } from "../ui/phone";
import { useRefresh } from "../ui/PhoneScreen";
import { useTheme } from "../ui/theme";
import { RAIL, YearRail, type RailRef } from "./YearRail";

/** `past` and `upcoming` in the order they are shown (core/feed.ts, feedOrder). */
export type FeedProps = { past: EventSummary[]; upcoming: EventSummary[]; counts: Record<string, number>; loading: boolean; error: unknown; onRetry: () => void };

type Line = { stop: number; year?: string; title: string; e?: undefined } | { stop: number; year?: string; e: EventSummary };

export function PhoneFeed({ past, upcoming, counts, loading, error, onRetry }: FeedProps) {
  const t = useTheme();
  const list = useRef<FlashListRef<Line>>(null);
  const rail = useRef<RailRef>(null);
  useScrollToTop(list as never);
  const refresh = useRefresh();
  const { lines, heads, stops } = useMemo(() => {
    const years = byYear(past).map((g) => ({ title: g.year, year: g.year as string | undefined, events: g.events }));
    const groups = upcoming.length ? [{ title: "Coming up", year: undefined, events: upcoming }, ...years] : years;
    const lines: Line[] = [], heads: number[] = [];
    groups.forEach((g, stop) => {
      heads.push(lines.length);
      lines.push({ stop, year: g.year, title: g.title }, ...g.events.map((e) => ({ stop, year: g.year, e })));
    });
    return { lines, heads, stops: groups.map((g) => ({ title: g.title, short: g.year ?? "Next" })) };
  }, [past, upcoming]);
  const railed = stops.length > 2; // fewer are a flick apart
  // One jump at a time, then on to wherever the finger has got to: a jump takes a few steps (rows are measured as they are drawn), and two at
  // once end up in neither place. One that never says it is done does not hold up the next. A long one over rows not yet measured can stop
  // short, so it is looked at where it came to and made again from there.
  const short = (index: number) => {
    const l = list.current, row = l?.getLayout(index);
    if (!l || !row) return false;
    const end = l.getFirstItemOffset() + l.getChildContainerDimensions().height - l.getWindowSize().height;
    const at = l.getAbsoluteLastScrollOffset(), to = Math.min(l.getFirstItemOffset() + row.y, Math.max(0, end));
    return at < to - 2 || at > to + 2 + 24; // (24: the space under the last row)
  };
  const jump = useRef({ to: -1, going: false });
  const go = async (index: number) => {
    const j = jump.current;
    j.to = index;
    if (j.going) return;
    j.going = true;
    while (j.to >= 0) {
      const to = j.to;
      j.to = -1;
      for (let tries = 0; tries < 6 && j.to < 0; tries++) {
        await Promise.race([list.current?.scrollToIndex({ index: to, animated: false }), new Promise((ok) => setTimeout(ok, 700))]).catch(() => {});
        await new Promise((ok) => setTimeout(ok, 50)); // the list hears where it is a moment later
        if (!short(to)) break;
      }
    }
    j.going = false;
  };
  // The strip follows the heading, except after a jump: the last years cannot come all the way up, and what was picked stays marked until
  // the list is moved by hand.
  const picked = useRef(false);
  const top = useRef(0);
  const follow = () => { if (!picked.current) rail.current?.at(top.current); };
  return (
    <View style={{ flex: 1 }}>
      <FlashList ref={list} data={lines} keyExtractor={(l) => l.e?.id ?? `year ${l.year ?? "coming"}`} getItemType={(l) => (l.e ? "event" : "year")} stickyHeaderIndices={heads}
        contentInsetAdjustmentBehavior="automatic" refreshControl={refresh as never} contentContainerStyle={{ paddingBottom: 24 }} showsVerticalScrollIndicator={!railed}
        onChangeStickyIndex={(i) => { const l = lines[i]; if (l) { top.current = l.stop; follow(); } }} onScrollBeginDrag={() => { picked.current = false; follow(); }}
        renderItem={({ item: l }) => l.e
          ? <View style={{ paddingLeft: touch.pad, paddingRight: railed ? RAIL : touch.pad }}><EventRow e={l.e} tasks={counts[l.e.id] ?? 0} inYear={l.year} /></View>
          : <View style={[styles.head, { backgroundColor: t.page }]}><Text role="heading" style={{ color: t.ink, fontSize: 20, fontWeight: "700" }}>{l.title}</Text></View>}
        ListHeaderComponent={error ? <NotLoaded error={error} onRetry={onRetry} over={lines.length > 0} /> : undefined}
        ListEmptyComponent={loading ? <Busy /> : error ? <></> : <Text style={{ color: t.muted, fontSize: 16, textAlign: "center", paddingTop: 48 }}>No events to show.</Text>} />
      {railed ? <YearRail ref={rail} stops={stops} onPick={(i) => { picked.current = true; void go(heads[i]!); }} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({ head: { paddingHorizontal: touch.pad, paddingTop: 12, paddingBottom: 6 } });
