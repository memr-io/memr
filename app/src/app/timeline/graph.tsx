// The timeline as a graph: the life as one line from birth to today, spans forking off it. It loads the events of the window
// on screen (plus a window either side, as far as it is drawn) at the detail that zoom calls for, and refits to the whole life on "Fit".
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { addDays, covers, type Ask } from "../../core/feed";
import { YEAR, clampWindow, fitWindow, minImportanceForSpan, startOf } from "../../core/graph-scene";
import { lanesWithOff, shownEvents } from "../../core/lane-filter";
import { useLanes } from "../../core/lanes";
import { entryPath } from "../../core/markdown";
import { errorText } from "../../core/notes";
import { api, ext, plain } from "../../core/shared";
import { today } from "../../core/today";
import { Btn, Meta } from "../../ui/bits";
import { NotLoaded } from "../../ui/NotLoaded";
import { LanePicker, useLanesOff } from "../../ui/LanePicker";
import { LifeGraph } from "../../ui/LifeGraph";
import { usePhone } from "../../ui/phone";
import { TimelineViews } from "../../ui/TimelineViews";
import { graph, useTimelineView } from "../../ui/timeline-view";
import { ActionIcon } from "../../ui/icons";
import { size, useTheme } from "../../ui/theme";
import { Text } from "react-native";

const iso = (t: number) => today(new Date(t));

/** Birth starts the trunk: the life lane's "Born" event, else the earliest date known. And the last planned event in the next year. */
async function lifeBounds() {
  const m = await api.manifest().catch(() => null);
  const from = m?.span.from ?? "1900-01-01";
  const life = await api.range({ from, to: today(), min_importance: 1, lanes: ["life"] }).catch(() => []);
  const born = life.find((e) => /^born\b/i.test(plain(e.title)))?.start ?? null;
  const ahead = await api.range({ from: addDays(today(), 1), to: addDays(today(), 365), min_importance: 1, lanes: [] }).catch(() => []);
  const starts = ahead.filter((e) => e.start && e.start > today()).map((e) => startOf(e.start!));
  return { birth: born ?? m?.span.from ?? null, plannedUntil: starts.length ? Math.max(...starts) : null };
}

export default function Graph() {
  const t = useTheme();
  const router = useRouter();
  const p = useLocalSearchParams<{ all?: string }>();
  const phone = usePhone();
  const view = useTimelineView();
  const all = phone ? view.all : p.all === "1";
  const lanes = useLanes();
  const life = useQuery({ queryKey: ["life-bounds"], queryFn: lifeBounds, staleTime: 5 * 60_000 });
  const birth = life.data?.birth ? startOf(life.data.birth) : Date.now() - 40 * YEAR;
  const fit = (): [number, number] => {
    const now = Date.now();
    const to = life.data?.plannedUntil && life.data.plannedUntil > now ? life.data.plannedUntil : now;
    return fitWindow(birth, to, now);
  };
  const [win, setWin] = useState<[number, number] | null>(null);
  useEffect(() => { if (life.data && !win) setWin(fit()); }, [life.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const [w0, w1] = win ?? fit();
  const move = (a: number, b: number) => setWin(clampWindow(a, b, birth, Date.now()));

  // What to load: the window and some either side, at the detail for this zoom. Asked a moment after the last move, and not again
  // while what was asked for has it all.
  const around = (a: number, b: number, windows = 1): Ask => {
    const span = w1 - w0, room = span * windows;
    return { from: iso(a - room), to: iso(Math.min(b + room, Date.now() + 2 * 365 * 86_400_000)), min: all ? 1 : minImportanceForSpan(span) };
  };
  const want = around(w0, w1, phone ? 5 : 1); // on a phone, further than a hard swipe goes: events that come in during one hold it up
  const [asked, setAsked] = useState(want);
  const ask = (next: Ask) => setAsked((was) => (covers(was, next) ? was : next));
  const gliding = useRef(false); // it asks for the rest when it is over
  useEffect(() => { if (gliding.current) return; const id = setTimeout(() => ask(want), 120); return () => clearTimeout(id); }, [want.from, want.to, want.min]); // eslint-disable-line react-hooks/exhaustive-deps
  // A swipe says where it will end as it sets off: all it passes is loaded at once, so that it is there in time.
  const glideTo = (a: number, b: number) => ask(around(Math.min(a, w0), Math.max(b, w1)));
  const q = useQuery({
    queryKey: ["graph", asked],
    enabled: !!life.data,
    queryFn: () => {
      const { from, to, min } = asked;
      return api.range({ from, to, min_importance: min, lanes: [] });
    },
    placeholderData: keepPreviousData,
  });
  // Lanes laid over the timeline from elsewhere, if the deployment has any: read-only, drawn apart under the graph.
  const overlays = ext().overlays;
  const oLanes = useQuery({ queryKey: ["overlay-lanes"], enabled: !!overlays, queryFn: () => overlays!.list() });
  const anyShown = (oLanes.data ?? []).some((l) => l.added && l.shown);
  const oEvents = useQuery({
    queryKey: ["overlay-events", asked],
    enabled: !!overlays && anyShown && !!life.data,
    queryFn: () => {
      const { from, to, min } = asked;
      return overlays!.events({ from, to, min_importance: min });
    },
    placeholderData: keepPreviousData,
  });
  // the same objects from one render to the next, so the graph is only drawn again when they change
  const over = useMemo(() => (oLanes.data && anyShown ? { lanes: oLanes.data, events: oEvents.data ?? [] } : undefined), [oLanes.data, oEvents.data, anyShown]);
  const off = useLanesOff();
  const events = useMemo(() => shownEvents(q.data ?? [], lanes, off), [q.data, lanes, off]);
  const graphLanes = useMemo(() => lanesWithOff(lanes, off), [lanes, off]);
  const min = asked.min;
  const zoom = (factor: number) => { const m = (w0 + w1) / 2, h = ((w1 - w0) / 2) * factor; move(m - h, m + h); };
  // the phone app's sheet zooms this graph from outside it
  useEffect(() => {
    const mine = { zoom, fit: () => setWin(fit()) };
    graph.now = mine;
    return () => { if (graph.now === mine) graph.now = null; };
  });

  const failed = !q.error ? null : phone ? <NotLoaded error={q.error} onRetry={() => void q.refetch()} over={q.data ? true : "bare"} /> : <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}><Meta>Couldn't load events: {errorText(q.error)}</Meta><Btn text="Retry" onPress={() => void q.refetch()} /></View>;
  const drawing = (
    <LifeGraph lanesHidden={!events.length && !!q.data?.length} events={events} lanes={graphLanes} birth={birth} w0={w0} w1={w1} loading={q.isPending || life.isPending} onWindow={(a, b, glides) => { gliding.current = !!glides; setWin([a, b]); }} onGlide={glideTo} overlays={over}
      onSelect={(id) => router.push(entryPath(events.find((e) => e.id === id)?.kind === "todo" ? "todo" : "event", id) as never)} />
  );
  // The phone app gives the graph the whole screen under the header; what it shows is chosen in a sheet, and once it has been moved
  // a button in its corner fits the whole life again.
  if (phone) {
    const [f0, f1] = fit();
    const moved = Math.abs(w0 - f0) + Math.abs(w1 - f1) > (f1 - f0) * 0.02;
    return (
      <View style={{ flex: 1 }}>
        {failed ? <View style={{ paddingHorizontal: 16, paddingVertical: 8 }}>{failed}</View> : null}
        {drawing}
        {win && moved ? (
          <Pressable role="button" aria-label="Fit the whole life" onPress={() => setWin(fit())} hitSlop={6}
            style={({ pressed }) => ({ position: "absolute", left: 10, top: 40, width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? t.pageAlt : t.raised, borderWidth: 1, borderColor: t.grid })}>
            <ActionIcon name="fit" size={20} color={t.accent} />
          </Pressable>
        ) : null}
      </View>
    );
  }

  return (
    <View style={{ flex: 1, padding: 12, gap: 8 }}>
      <View style={{ flexDirection: "row", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <Text role="heading" aria-level={2} style={{ color: t.ink, fontSize: size.title, fontWeight: "600", marginRight: 8 }}>Timeline</Text>
        <TimelineViews at="graph" />
        <Btn text="Zoom in" onPress={() => zoom(2 / 3)} />
        <Btn text="Zoom out" onPress={() => zoom(1.5)} />
        <Btn text="Fit" onPress={() => setWin(fit())} />
        <Btn text={all ? "Auto detail" : "Show everything"} onPress={() => router.setParams({ all: all ? undefined : "1" })} />
        <Meta>{min <= 1 ? "Showing everything" : `Showing importance ${min} and up (zoom in for more)`}</Meta>
      </View>
      <LanePicker lanes={lanes} seen={(q.data ?? []).map((e) => e.lane)} />
      {failed}
      {drawing}
    </View>
  );
}
