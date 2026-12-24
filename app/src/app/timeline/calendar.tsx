// The timeline as a calendar: one month at a time (?m=YYYY-MM), a day picked (?d=YYYY-MM-DD) and its events listed under the
// grid. Events known to the day sit on the days they cover; those known only to the month are listed above the grid. On a wide
// screen each day shows its first titles, on a phone a dot per event in its lane's color. A day that continues an event begun
// earlier (and today, for any event still going on) draws its lane line dashed. Journal entries are listed under the picked day only. The arrow keys move between days.
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState, type ComponentRef } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { continues, monthGrid, parseMonth, placeMonth, shiftMonth, type MonthEvents } from "../../core/calendar";
import { addDays } from "../../core/feed";
import { shownEvents } from "../../core/lane-filter";
import { daySections, isJournal } from "../../core/journal";
import { laneLook, useLanes } from "../../core/lanes";
import { errorText } from "../../core/notes";
import { api, plain, type LaneDef } from "../../core/shared";
import { today } from "../../core/today";
import { Btn, Group, Meta } from "../../ui/bits";
import { NotLoaded } from "../../ui/NotLoaded";
import { Chevron } from "../../ui/icons";
import { JournalBox, JournalRow } from "../../ui/Journal";
import { MonthSwipe } from "../../ui/MonthSwipe";
import { touch, usePhone } from "../../ui/phone";
import { EventRow } from "../../ui/EventRow";
import { LanePicker, useLanesOff } from "../../ui/LanePicker";
import { Screen } from "../../ui/Screen";
import { calendarDay } from "../../ui/timeline-view";
import { TimelineViews } from "../../ui/TimelineViews";
import { size, useTheme, type Theme } from "../../ui/theme";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Under this width a day shows dots instead of titles. */
const WIDE = 560;
const MAX_TITLES = 3;
const MAX_DOTS = 4;

const utc = (iso: string) => new Date(`${iso}T00:00:00Z`);
const monthName = (ym: string) => utc(`${ym}-01`).toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });
const dayName = (iso: string) => utc(iso).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
const weekdays = (week: string[], style: "short" | "narrow") => week.map((d) => utc(d).toLocaleDateString(undefined, { weekday: style, timeZone: "UTC" }));

export default function Calendar() {
  const t = useTheme();
  const router = useRouter();
  const phone = usePhone();
  const address = useLocalSearchParams<{ m?: string; d?: string }>();
  // The month and day are the page's address in a browser. The phone app keeps them here, as there is no address to see, and one written
  // on every tap would make each wait for the navigation; an address that names them still picks them.
  const [here, setHere] = useState(address);
  useEffect(() => { if (phone && (address.m || address.d)) setHere({ m: address.m, d: address.d }); }, [phone, address.m, address.d]);
  const p = phone ? here : address;
  const show = phone ? (to: { m?: string; d?: string }) => setHere((was) => ({ ...was, ...to })) : router.setParams;
  const now = today();
  const ym = parseMonth(p.m ?? (p.d && DAY.test(p.d) ? p.d.slice(0, 7) : undefined), now);
  const grid = monthGrid(ym);
  const first = grid[0][0], last = grid[grid.length - 1][6];
  const lanes = useLanes();
  const q = useQuery({
    queryKey: ["calendar", first, last],
    queryFn: () => api.range({ from: first, to: last, min_importance: 0, lanes: [] }),
    placeholderData: keepPreviousData,
  });
  const off = useLanesOff();
  const placed = placeMonth(shownEvents(q.data ?? [], lanes, off), grid, ym, now);
  // The picked day: the address's, else today in today's month, else the month's first day with something on it.
  const busy = grid.flat().find((d) => d.startsWith(ym) && placed.days[d].some((x) => !isJournal(x.e)));
  const picked = p.d && DAY.test(p.d) && p.d >= first && p.d <= last ? p.d : now.startsWith(ym) ? now : busy ?? `${ym}-01`;
  const go = (m: string, d?: string) => show({ m, d });
  const pick = (d: string) => show({ m: d.startsWith(ym) ? ym : d.slice(0, 7), d });
  useEffect(() => { if (phone) calendarDay.picked = picked; }, [phone, picked]);
  const [width, setWidth] = useState(0);
  const wide = width >= WIDE;
  const failed = !q.error ? null : phone ? <NotLoaded error={q.error} onRetry={() => void q.refetch()} over={q.data ? true : "bare"} /> : <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}><Meta>Couldn't load events: {errorText(q.error)}</Meta><Btn text="Retry" onPress={() => void q.refetch()} /></View>;
  const sometime = placed.sometime.length ? (
    <View><Group title={`Sometime in ${monthName(ym)}`} count={placed.sometime.length} />{placed.sometime.map((e) => (isJournal(e) ? <JournalRow key={e.id} e={e} /> : <EventRow key={e.id} e={e} />))}</View>
  ) : null;
  // The phone app: the month's name and its arrows over a grid that also turns with a swipe; the picked day's events come right under it.
  if (phone) {
    const step = (label: string, n: number) => (
      <Pressable role="button" aria-label={label} onPress={() => go(shiftMonth(ym, n))} style={({ pressed }) => ({ width: touch.target, height: touch.target, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.4 : 1 })}><Chevron left={n < 0} size={24} color={t.accent} /></Pressable>
    );
    return (
      <Screen title="Timeline" bare>
        <View style={{ flexDirection: "row", alignItems: "center", marginRight: -10 }}>
          <Text role="heading" aria-level={3} aria-live="polite" style={{ flex: 1, color: t.ink, fontSize: 20, fontWeight: "700" }}>{monthName(ym)}</Text>
          {ym !== now.slice(0, 7) || picked !== now ? <Btn text="Today" onPress={() => show({ m: now.slice(0, 7), d: now })} /> : null}
          {step("Previous month", -1)}{step("Next month", 1)}
        </View>
        {failed}
        <MonthSwipe onTurn={(n) => go(shiftMonth(ym, n))}>
          <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
            <Month grid={grid} ym={ym} now={now} picked={picked} placed={placed} lanes={lanes} wide={wide} t={t} onPick={pick} loading={q.isPending} bare />
          </View>
        </MonthSwipe>
        {q.data ? <DayList day={picked} now={now} items={placed.days[picked] ?? []} /> : null}
        {sometime}
      </Screen>
    );
  }

  return (
    <Screen title="Timeline">
      <TimelineViews at="calendar" />
      <LanePicker lanes={lanes} seen={(q.data ?? []).map((e) => e.lane)} />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Btn text="‹" label="Previous month" onPress={() => go(shiftMonth(ym, -1))} />
        <Btn text="›" label="Next month" onPress={() => go(shiftMonth(ym, 1))} />
        <Text role="heading" aria-level={3} aria-live="polite" style={{ color: t.ink, fontSize: size.body, fontWeight: "600" }}>{monthName(ym)}</Text>
        <Btn text="Today" onPress={() => show({ m: now.slice(0, 7), d: now })} />
        <Btn text="Add event" tone="primary" onPress={() => router.push(`/event/new?start=${picked}` as never)} />
      </View>
      {failed}
      {sometime}
      <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        <Month grid={grid} ym={ym} now={now} picked={picked} placed={placed} lanes={lanes} wide={wide} t={t} onPick={pick} loading={q.isPending} />
      </View>
      <DayList day={picked} now={now} items={placed.days[picked] ?? []} />
    </Screen>
  );
}

function Month({ grid, ym, now, picked, placed, lanes, wide, t, onPick, loading, bare }: {
  grid: string[][]; ym: string; now: string; picked: string; placed: MonthEvents; lanes: LaneDef[]; wide: boolean; t: Theme;
  onPick: (d: string) => void; loading: boolean;
  /** Without the lines around the days (the phone app). */
  bare?: boolean;
}) {
  const host = useRef<ComponentRef<typeof View>>(null);
  // Arrow keys move the picked day (a week up or down), Home and End go to the week's ends; focus follows the picked day,
  // which is the only day in the Tab order. The web only: a phone moves by tapping.
  const moved = useRef(false);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const el = host.current as unknown as HTMLElement | null;
    if (!el) return;
    const key = (ev: KeyboardEvent) => {
      const at = (ev.target as HTMLElement).closest?.("[data-day]")?.getAttribute("data-day");
      if (!at) return;
      const wd = utc(at).getUTCDay();
      const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -wd, End: 6 - wd };
      if (!(ev.key in step)) return;
      ev.preventDefault();
      moved.current = true;
      onPick(addDays(at, step[ev.key]));
    };
    el.addEventListener("keydown", key);
    return () => el.removeEventListener("keydown", key);
  }, [onPick]);
  useEffect(() => {
    if (Platform.OS !== "web" || !moved.current) return;
    moved.current = false;
    (host.current as unknown as HTMLElement | null)?.querySelector<HTMLElement>(`[data-day="${picked}"]`)?.focus();
  }, [picked]);

  return (
    <View ref={host} role="group" aria-label={`${monthName(ym)}. Arrow keys move between days.`} aria-busy={loading}
      style={bare ? undefined : { borderWidth: 1, borderColor: t.grid, borderRadius: 8, overflow: "hidden" }}>
      <View style={{ flexDirection: "row", backgroundColor: bare ? undefined : t.surface }} aria-hidden>
        {weekdays(grid[0], wide ? "short" : "narrow").map((w, i) => (
          <Text key={i} style={{ flex: 1, textAlign: "center", paddingVertical: 6, color: t.muted, fontSize: 12, fontWeight: "600" }}>{w}</Text>
        ))}
      </View>
      {grid.map((week) => (
        <View key={week[0]} style={{ flexDirection: "row", borderTopWidth: bare ? 0 : 1, borderColor: t.grid }}>
          {week.map((d, i) => (
            <Day key={d} d={d} ym={ym} now={now} picked={picked === d} items={placed.days[d]} lanes={lanes} wide={wide} t={t} first={i === 0} onPick={onPick} bare={bare} />
          ))}
        </View>
      ))}
    </View>
  );
}

function Day({ d, ym, now, picked, items: all, lanes, wide, t, first, onPick, bare }: {
  d: string; ym: string; now: string; picked: boolean; items: MonthEvents["days"][string]; lanes: LaneDef[]; wide: boolean; t: Theme;
  first: boolean; onPick: (d: string) => void; bare?: boolean;
}) {
  const inMonth = d.startsWith(ym);
  // what happened that day first; the journal would fill the grid, so it is only under the picked day
  const { happened, goingOn } = daySections(all);
  const items = [...happened, ...goingOn];
  const isToday = d === now;
  const n = items.length;
  const label = `${dayName(d)}${isToday ? ", today" : ""}, ${n ? `${n} ${n === 1 ? "event" : "events"}: ${items.slice(0, MAX_TITLES).map((x) => plain(x.e.title)).join(", ")}${n > MAX_TITLES ? ", and more" : ""}` : "nothing"}`;
  return (
    <Pressable role="button" aria-label={label} aria-pressed={picked} aria-current={isToday ? "date" : undefined}
      focusable={picked} {...({ tabIndex: picked ? 0 : -1 } as object)} onPress={() => onPick(d)} {...(Platform.OS === "web" ? { dataSet: { day: d } } : {})}
      // react-native-web passes `focused` too; the focus ring is the style guide's 2px accent outline
      style={(({ focused }: { focused?: boolean }) => ({
        flex: 1, minWidth: 0, minHeight: wide ? 96 : 52, padding: 4, gap: 3,
        borderLeftWidth: first || bare ? 0 : 1, borderColor: t.grid,
        backgroundColor: bare ? undefined : inMonth ? t.surface : t.page,
        outlineStyle: focused ? "solid" : undefined, outlineWidth: focused ? 2 : 0, outlineColor: t.accent, outlineOffset: -2,
      })) as never}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: wide ? "flex-start" : "center" }}>
        <Text style={{
          ...(bare ? { minWidth: 32, height: 32, lineHeight: picked && !isToday ? 29 : 32, borderRadius: 16, fontSize: 16 } : { minWidth: 24, height: 24, lineHeight: 24, borderRadius: 12, fontSize: size.small }), textAlign: "center", includeFontPadding: false,
          fontWeight: isToday || picked ? "700" : "400",
          color: isToday ? t.page : inMonth ? t.ink : t.muted, backgroundColor: isToday ? t.accent : "transparent",
          borderWidth: picked && !isToday ? 1.5 : 0, borderColor: t.accent,
        }}>{Number(d.slice(8))}</Text>
      </View>
      {wide ? (
        <>
          {items.slice(0, MAX_TITLES).map(({ e, part }) => {
            const look = laneLook(lanes, e.lane, t);
            return (
              <Text key={e.id} numberOfLines={1} style={{ fontSize: 12, color: t.ink2, borderLeftWidth: 3, borderLeftColor: look.color, borderStyle: continues(part) ? "dashed" : "solid", paddingLeft: 4, opacity: inMonth ? 1 : 0.7 }}>
                {continues(part) ? "↳ " : ""}{plain(e.title)}{part === "end" ? " (ends)" : part === "ongoing" ? " (ongoing)" : ""}
              </Text>
            );
          })}
          {n > MAX_TITLES ? <Text style={{ fontSize: 12, color: t.muted }}>+{n - MAX_TITLES} more</Text> : null}
        </>
      ) : n ? (
        <View style={{ flexDirection: "row", justifyContent: "center", flexWrap: "wrap", gap: 2 }}>
          {/* a day that continues an event shows it as a ring rather than a dot */}
          {items.slice(0, MAX_DOTS).map(({ e, part }) => {
            const c = laneLook(lanes, e.lane, t).color;
            return <View key={e.id} style={{ width: 6, height: 6, borderRadius: 3, borderWidth: 1.5, borderColor: c, backgroundColor: continues(part) ? "transparent" : c }} />;
          })}
          {n > MAX_DOTS ? <Text style={{ fontSize: 10, lineHeight: 10, color: t.muted }}>+</Text> : null}
        </View>
      ) : null}
    </Pressable>
  );
}

/** The picked day: what happened on it, its journal (with a box to add to it, unless it is still to come), then what was going on. */
function DayList({ day, now, items }: { day: string; now: string; items: MonthEvents["days"][string] }) {
  const { happened, journal, goingOn } = daySections(items);
  const row = ({ e, part }: MonthEvents["days"][string][number]) => <EventRow key={e.id} e={e} continuing={continues(part)} />;
  return (
    <View>
      <View role="list" aria-label={`Events on ${dayName(day)}`}>
        <Group title={dayName(day)} count={happened.length} />
        {happened.map(row)}
        {happened.length || journal.length ? null : <Meta>Nothing on this day.</Meta>}
      </View>
      {journal.length || day <= now ? <Group title="Journal" count={journal.length || undefined} /> : null}
      {journal.length ? <View role="list" aria-label={`Journal, ${dayName(day)}`}>{journal.map((e) => <JournalRow key={e.id} e={e} />)}</View> : null}
      {day <= now ? <JournalBox key={day} day={day} placeholder={day === now ? "What happened today?" : "What happened that day?"} /> : null}
      {goingOn.length ? <View role="list" aria-label={`Going on, ${dayName(day)}`}><Group title="Going on" count={goingOn.length} />{goingOn.map(row)}</View> : null}
    </View>
  );
}
