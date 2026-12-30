// Settings > Lanes in the phone app: the lanes as a list, each opening a sheet for its name, color, hiding and deleting. "Reorder" in the
// header turns the rows' ends into arrows. Lanes laid over the timeline from outside the space follow. The browser's is ui/settings/Lanes.tsx.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { laneLook } from "../core/lanes";
import { DEFAULT_LANES, api, caps, ext, type LaneDef } from "../core/shared";
import { Btn, Meta } from "../ui/bits";
import { Busy } from "../ui/Busy";
import { confirm } from "../ui/confirm";
import { Field, Input } from "../ui/form";
import { haptic } from "../ui/haptics";
import { Disclosure, Tick } from "../ui/icons";
import { laneColorChoices } from "../ui/lane-colors";
import { NotLoaded } from "../ui/NotLoaded";
import { touch } from "../ui/phone";
import { Screen } from "../ui/Screen";
import { Result, msg } from "../ui/settings/bits";
import { byPosition, overlayName } from "../ui/settings/overlay-lanes";
import { useSay } from "../ui/status";
import { useLeave } from "../ui/nav-trail";
import { useTheme } from "../ui/theme";
import { Row, RowGroup } from "./Rows";
import { Sheet } from "./Sheet";

const useLaneList = () => useQuery({ queryKey: ["lanes"], queryFn: () => api.lanes() });
const useOverlayList = () => useQuery({ queryKey: ["overlay-lanes"], enabled: !!ext().overlays, queryFn: () => ext().overlays!.list() });
/** Everything that shows lanes, the overlay ones too, is read again. */
const useReread = () => { const qc = useQueryClient(); return () => qc.invalidateQueries(); };

/** The order shown: the taps' own at once, written behind them one at a time, the latest order last. */
function useOrder(saved: string[]) {
  const say = useSay();
  const reread = useReread();
  const [shown, setShown] = useState<string[] | null>(null);
  const want = useRef<string[] | null>(null);
  const writing = useRef(false);
  const order = shown && shown.length === saved.length && shown.every((k) => saved.includes(k)) ? shown : saved;
  const move = async (key: string, by: number, write: (keys: string[]) => Promise<void>) => {
    const next = [...(want.current ?? order)], i = next.indexOf(key), j = i + by;
    if (i < 0 || j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    haptic.tick();
    want.current = next; setShown(next);
    if (writing.current) return;
    writing.current = true;
    try {
      for (let done: string[] | null = null; want.current && done !== want.current;) { done = want.current; await write(done); }
    } catch (e) { haptic.bad(); say(msg(e), true); }
    finally { writing.current = false; want.current = null; await reread(); setShown(null); }
  };
  return { order, move };
}

export function LanesPage() {
  const router = useRouter();
  const t = useTheme();
  const say = useSay();
  const reread = useReread();
  const q = useLaneList();
  const o = useOverlayList();
  const [moving, setMoving] = useState(false);
  const [adding, setAdding] = useState("");
  const lanes = q.data?.length ? q.data : DEFAULT_LANES;
  const over = (o.data ?? []).filter((l) => l.added).sort(byPosition);
  const offered = (o.data ?? []).filter((l) => !l.added).sort((a, b) => overlayName(a).localeCompare(overlayName(b)));
  const mine = useOrder(lanes.map((l) => l.key));
  const theirs = useOrder(over.map((l) => l.id));
  if (!q.data) return <Screen title="Lanes">{q.isError ? <NotLoaded error={q.error} onRetry={() => void q.refetch()} /> : <Busy />}</Screen>;
  const sheet = (part: string, key?: string) => router.push(`/section-sheet/lanes?part=${part}${key ? `&key=${encodeURIComponent(key)}` : ""}` as never);
  const add = async (id: string, label: string) => {
    setAdding(id);
    try { await ext().overlays!.set(id, { shown: true, position: over.length }); haptic.good(); say(`${label} is on your timeline.`); }
    catch (e) { haptic.bad(); say(msg(e), true); }
    finally { setAdding(""); await reread(); }
  };
  const arrows = (name: string, i: number, n: number, go: (by: number) => void) => n < 2 ? undefined : (
    <View style={styles.arrows}>
      <Arrow up name={name} off={i === 0} onPress={() => go(-1)} /><Arrow name={name} off={i === n - 1} onPress={() => go(1)} />
    </View>
  );
  const canMove = lanes.length > 1 || over.length > 1;
  return (
    <Screen title="Lanes" actions={canMove ? [{ label: moving ? "Done" : "Reorder", strong: moving, onPress: () => { haptic.tick(); setMoving(!moving); } }] : []}>
      <RowGroup foot="Lanes group the events in the space you are viewing. A hidden lane stays out of the timeline and the forms; its events stay.">
        {mine.order.map((key, i) => {
          const l = lanes.find((x) => x.key === key)!, look = laneLook(lanes, key, t);
          return moving ? <Row key={key} color={look.color} text={l.label} right={arrows(l.label, i, lanes.length, (by) => void mine.move(key, by, (k) => api.reorderLanes(k)))} />
            : <Row key={key} color={look.color} text={l.label} value={l.hidden ? "Hidden" : undefined} onPress={() => sheet("lane", key)} />;
        })}
      </RowGroup>
      {moving ? null : <RowGroup><Row act text="Add a lane…" onPress={() => sheet("add")} /></RowGroup>}
      {over.length || offered.length ? (
        <RowGroup title="Overlay lanes" foot="From outside this space, laid under your own lanes on the timeline. They are read-only and change nothing here.">
          {theirs.order.map((id, i) => {
            const l = over.find((x) => x.id === id)!, name = overlayName(l);
            return moving ? <Row key={id} color={l.color ?? t.muted} text={name}
              right={arrows(name, i, over.length, (by) => void theirs.move(id, by, async (ids) => { for (const [k, x] of ids.entries()) await ext().overlays!.set(x, { position: k }); }))} />
              : <Row key={id} color={l.color ?? t.muted} text={name} value={l.shown ? undefined : "Hidden"} onPress={() => sheet("overlay", id)} />;
          })}
          {moving ? null : offered.map((l) => (
            <Row key={l.id} text={overlayName(l)} sub={l.events != null ? `${l.events} event${l.events === 1 ? "" : "s"}` : undefined}
              right={<Btn text="Add" label={`Add ${l.label}`} disabled={!!adding} onPress={() => void add(l.id, l.label)} />} />
          ))}
        </RowGroup>
      ) : null}
      {o.isError ? <Result text={msg(o.error)} error /> : null}
    </Screen>
  );
}

function Arrow({ up, name, off, onPress }: { up?: boolean; name: string; off: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable role="button" aria-label={`Move ${name} ${up ? "up" : "down"}`} aria-disabled={off} disabled={off} onPress={onPress}
      style={({ pressed }) => [styles.arrow, { opacity: off ? 0.25 : pressed ? 0.5 : 1 }]}>
      <View style={up ? { transform: [{ rotate: "180deg" }] } : undefined}><Disclosure open size={22} color={t.accent} /></View>
    </Pressable>
  );
}

/** Colors to tap, a tick on the one chosen. */
function Colors({ value, choices, onPick }: { value: string; choices: [string, string][]; onPick: (c: string) => void }) {
  return (
    <View role="radiogroup" aria-label="Color" style={styles.colors}>
      {choices.map(([c, name]) => (
        <Pressable key={c} role="radio" aria-label={name} aria-checked={c === value} onPress={() => { haptic.tick(); onPick(c); }} style={styles.color}>
          <View style={[styles.dot, { backgroundColor: c }]}>{c === value ? <Tick size={18} color="#ffffff" /> : null}</View>
        </Pressable>
      ))}
    </View>
  );
}

export function LanesSheet() {
  const { part, key } = useLocalSearchParams<{ part?: string; key?: string }>();
  const q = useLaneList();
  const o = useOverlayList();
  // what the sheet opened on: it keeps its size while it closes, even after its lane is gone
  const lane = useFirst(q.data?.find((l) => l.key === key)), over = useFirst(o.data?.find((l) => l.id === key));
  if (part === "overlay") return over ? <OverlaySheet l={over} /> : <Missing busy={o.isPending} />;
  if (part === "add") return q.data ? <LaneSheet lanes={q.data} /> : <Missing busy={q.isPending} />;
  return lane && q.data ? <LaneSheet lanes={q.data} l={lane} /> : <Missing busy={q.isPending} />;
}

function useFirst<T>(x: T | undefined): T | undefined {
  const first = useRef(x);
  first.current ??= x;
  return first.current;
}
const Missing = ({ busy }: { busy: boolean }) => <Sheet title="Lane">{busy ? <Busy /> : <Meta>This lane is no longer here.</Meta>}</Sheet>;

/** One write, then the lists are read again and the sheet closes over a page that already shows it; a problem stays in the sheet. */
function useWrite() {
  const qc = useQueryClient();
  const leave = useLeave();
  const say = useSay();
  const reread = useReread();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const write = async (fn: () => Promise<void>, done: string) => {
    if (busy) return;
    setBusy(true); setProblem("");
    try {
      await fn();
      await Promise.all([qc.invalidateQueries({ queryKey: ["lanes"] }), qc.invalidateQueries({ queryKey: ["overlay-lanes"] })]);
      haptic.good(); say(done); leave(); void reread();
    } catch (e) { haptic.bad(); setProblem(msg(e)); setBusy(false); }
  };
  return { busy, problem, write };
}

function LaneSheet({ lanes, l }: { lanes: LaneDef[]; l?: LaneDef }) {
  const t = useTheme();
  const { busy, problem, write } = useWrite();
  // the color it has when none was chosen for it
  const own = (l ? laneLook(lanes.map((x) => (x.key === l.key ? { ...x, color: null } : x)), l.key, t).color : t.newLanes[lanes.length % t.newLanes.length]).toLowerCase();
  const [name, setName] = useState(l?.label ?? "");
  const [color, setColor] = useState<string | null>(l?.color?.toLowerCase() ?? null);
  const choices = laneColorChoices([[own, "Original color"], ...(l?.color ? [[l.color, "Its color now"] as [string, string]] : [])]);
  const label = name.trim();
  const changed = !l || label !== l.label || color !== (l.color?.toLowerCase() ?? null);
  const save = () => {
    if (!label || !changed) return;
    void write(() => (l ? api.updateLane(l.key, { ...(label !== l.label ? { label } : {}), ...(color !== (l.color?.toLowerCase() ?? null) ? { color } : {}) }) : api.addLane(label, color)), l ? "Lane saved." : "Lane added.");
  };
  const remove = async () => { if (await confirm(`Delete the lane "${l!.label}"? This can't be undone.`, "Delete")) await write(() => api.deleteLane(l!.key), "Lane deleted."); };
  return (
    <Sheet title={l ? l.label : "Add a lane"}>
      <Field label="Name"><Input label="Name" placeholder={l ? undefined : "Gifts, or Concerts"} value={name} onChangeText={setName} autoFocus={!l} maxLength={40} returnKeyType="done" onSubmitEditing={save} /></Field>
      <Field label="Color"><Colors value={color ?? own} choices={choices} onPick={(c) => setColor(c === own ? null : c)} /></Field>
      <Result text={problem} error />
      <Btn text={busy ? "One moment…" : l ? "Save" : "Add"} tone="primary" disabled={busy || !label || !changed} onPress={save} />
      {l ? (
        <View style={styles.pair}>
          <View style={{ flex: 1 }}><Btn text={l.hidden ? "Show lane" : "Hide lane"} disabled={busy} onPress={() => void write(() => api.updateLane(l.key, { hidden: !l.hidden }), l.hidden ? `${l.label} is shown.` : `${l.label} is hidden.`)} /></View>
          {!l.builtin || caps().builtin_lanes_deletable === true ? <View style={{ flex: 1 }}><Btn text="Delete…" tone="danger" disabled={busy} onPress={() => void remove()} /></View> : null}
        </View>
      ) : null}
    </Sheet>
  );
}

function OverlaySheet({ l }: { l: import("../core/shared").OverlayLane }) {
  const t = useTheme();
  const { busy, problem, write } = useWrite();
  const overlays = ext().overlays!;
  const now = (l.color ?? t.muted).toLowerCase();
  const [color, setColor] = useState(now);
  return (
    <Sheet title={overlayName(l)}>
      <Field label="Color"><Colors value={color} choices={laneColorChoices([[now, "Its color now"]])} onPick={setColor} /></Field>
      <Btn text="Use its original color" disabled={busy} onPress={() => void write(() => overlays.set(l.id, { color: null }), "Color reset.")} />
      <Result text={problem} error />
      <Btn text={busy ? "One moment…" : "Save"} tone="primary" disabled={busy || color === now} onPress={() => void write(() => overlays.set(l.id, { color }), "Lane saved.")} />
      <View style={styles.pair}>
        <View style={{ flex: 1 }}><Btn text={l.shown ? "Hide lane" : "Show lane"} disabled={busy} onPress={() => void write(() => overlays.set(l.id, { shown: !l.shown }), l.shown ? `${l.label} is hidden.` : `${l.label} is shown.`)} /></View>
        <View style={{ flex: 1 }}><Btn text="Remove" tone="danger" disabled={busy} onPress={() => void write(() => overlays.remove(l.id), `${l.label} is off your timeline.`)} /></View>
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  arrows: { flexDirection: "row", marginVertical: -8, marginRight: -8 },
  arrow: { width: touch.target, height: touch.target, alignItems: "center", justifyContent: "center" },
  colors: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -4 },
  color: { width: "16.66%", height: 48, alignItems: "center", justifyContent: "center" },
  dot: { width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center" },
  pair: { flexDirection: "row", gap: 8 },
});
