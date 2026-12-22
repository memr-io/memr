// A month to pick a day from, opened under a date field in the phone app (a browser has its own picker). A date known only to the month
// opens at that month; the day picked replaces it.
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { monthGrid, parseMonth, shiftMonth } from "../core/calendar";
import { niceDate } from "../core/nice-dates";
import { today } from "../core/today";
import { haptic } from "./haptics";
import { Chevron } from "./icons";
import { touch } from "./phone";
import { useTheme } from "./theme";

const WEEK = ["S", "M", "T", "W", "T", "F", "S"];

export function DayPicker({ value, onPick }: { value: string; onPick: (day: string) => void }) {
  const t = useTheme();
  const now = today();
  const [ym, setYm] = useState(() => parseMonth(/^\d{4}-\d{2}/.test(value) ? value.slice(0, 7) : /^\d{4}$/.test(value) ? `${value}-01` : undefined, now));
  const step = (n: number) => { haptic.tick(); setYm((m) => shiftMonth(m, n)); };
  return (
    <View style={[styles.box, { backgroundColor: t.surface, borderColor: t.grid }]}>
      <View style={styles.head}>
        <Pressable role="button" aria-label="Previous month" onPress={() => step(-1)} style={styles.step}><Chevron left color={t.accent} /></Pressable>
        <Text role="heading" aria-live="polite" style={{ color: t.ink, fontSize: 16, fontWeight: "600" }}>{niceDate(ym)}</Text>
        <Pressable role="button" aria-label="Next month" onPress={() => step(1)} style={styles.step}><Chevron color={t.accent} /></Pressable>
      </View>
      <View style={styles.week} aria-hidden>{WEEK.map((d, i) => <Text key={i} style={[styles.day, { color: t.muted, fontSize: 12 }]}>{d}</Text>)}</View>
      {monthGrid(ym).map((week) => (
        <View key={week[0]} style={styles.week}>
          {week.map((d) => {
            const on = d === value, isToday = d === now;
            return (
              <Pressable key={d} role="button" aria-label={niceDate(d)} aria-selected={on} onPress={() => { haptic.tick(); onPick(d); }} style={styles.cell}>
                <Text style={[styles.dot, { backgroundColor: on ? t.accent : "transparent", color: on ? t.page : isToday ? t.accent : d.startsWith(ym) ? t.ink : t.muted, fontWeight: on || isToday ? "700" : "400" }]}>{Number(d.slice(8))}</Text>
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: StyleSheet.hairlineWidth, borderRadius: touch.radius, padding: 6 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  step: { width: touch.target, height: touch.target, alignItems: "center", justifyContent: "center" },
  week: { flexDirection: "row" },
  day: { flex: 1, textAlign: "center", paddingVertical: 4 },
  cell: { flex: 1, height: 40, alignItems: "center", justifyContent: "center" },
  dot: { width: 34, height: 34, borderRadius: 17, lineHeight: 34, textAlign: "center", textAlignVertical: "center", fontSize: 16, overflow: "hidden", includeFontPadding: false },
});
