// The phone app's timeline list: the years as sticky headings over rows that draw as they scroll into view, so a life of a thousand
// events scrolls as easily as ten. What is coming up is on top.
import { useScrollToTop } from "expo-router";
import { useMemo, useRef, type ComponentRef } from "react";
import { SectionList, StyleSheet, Text, View } from "react-native";
import { byYear } from "../core/feed";
import type { EventSummary } from "../core/shared";
import { Busy } from "../ui/Busy";
import { EventRow } from "../ui/EventRow";
import { NotLoaded } from "../ui/NotLoaded";
import { touch } from "../ui/phone";
import { useRefresh } from "../ui/PhoneScreen.native";
import { useTheme } from "../ui/theme";
import type { FeedProps } from "../ui/PhoneFeed";

export function PhoneFeed({ past, upcoming, counts, oldestFirst, loading, error, onRetry }: FeedProps) {
  const t = useTheme();
  const list = useRef<ComponentRef<typeof SectionList>>(null);
  useScrollToTop(list as never);
  const refresh = useRefresh();
  const sections = useMemo(() => {
    const years = byYear(oldestFirst ? past : [...past].reverse()).map((g) => ({ title: g.year, year: g.year as string | undefined, data: g.events }));
    return upcoming.length ? [{ title: "Coming up", year: undefined, data: upcoming }, ...years] : years;
  }, [past, upcoming, oldestFirst]);
  return (
      <SectionList ref={list as never} sections={sections} keyExtractor={(e: EventSummary) => e.id} contentInsetAdjustmentBehavior="automatic" refreshControl={refresh as never}
        initialNumToRender={12} windowSize={11} stickySectionHeadersEnabled contentContainerStyle={{ paddingHorizontal: touch.pad, paddingBottom: 24 }}
        renderSectionHeader={({ section }) => (
          <View style={[styles.head, { backgroundColor: t.page }]}><Text role="heading" style={{ color: t.ink, fontSize: 20, fontWeight: "700" }}>{section.title}</Text></View>
        )}
        renderItem={({ item, section }) => <EventRow e={item} tasks={counts[item.id] ?? 0} inYear={section.year} />}
        ListHeaderComponent={error ? <NotLoaded error={error} onRetry={onRetry} over={sections.length > 0} /> : undefined}
        ListEmptyComponent={loading ? <Busy /> : error ? <></> : <Text style={{ color: t.muted, fontSize: 16, textAlign: "center", paddingTop: 48 }}>No events to show.</Text>} />
  );
}

const styles = StyleSheet.create({ head: { marginHorizontal: -touch.pad, paddingHorizontal: touch.pad, paddingTop: 12, paddingBottom: 6 } });
