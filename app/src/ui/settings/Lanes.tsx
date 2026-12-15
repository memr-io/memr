// Lanes: add a custom lane, rename, recolor, reorder, hide or show, and delete a custom one. Built-in lanes can be renamed,
// recolored, reordered and hidden, never deleted (unless the host allows it). The service enforces the rules; its message is shown.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createElement, useEffect, useState } from "react";
import { Platform, Text, View } from "react-native";
import { laneLook } from "../../core/lanes";
import { DEFAULT_LANES, api, caps, ext, type LaneDef } from "../../core/shared";
import { Btn, Tag } from "../bits";
import { confirm } from "../confirm";
import { Input } from "../form";
import { radius, useTheme } from "../theme";
import { P, Result, msg } from "./bits";
import { OverlayLanes } from "./OverlayLanes";

/** A color well: the browser's color picker on the web, a swatch elsewhere. */
export function Swatch({ color, label, onPick }: { color: string; label: string; onPick: (c: string) => void }) {
  const t = useTheme();
  if (Platform.OS !== "web") return <View aria-label={label} style={{ width: 24, height: 24, borderRadius: radius, backgroundColor: color }} />;
  return createElement("input", {
    type: "color", value: color, "aria-label": label,
    onChange: (e: { target: { value: string } }) => onPick(e.target.value),
    style: { width: 32, height: 28, padding: 0, border: `1px solid ${t.grid}`, borderRadius: radius, background: "transparent" },
  });
}

function LaneName({ lane, onRename }: { lane: LaneDef; onRename: (label: string) => void }) {
  const [v, setV] = useState(lane.label);
  useEffect(() => setV(lane.label), [lane.label]);
  const commit = () => {
    const label = v.trim();
    if (!label) return setV(lane.label);
    if (label !== lane.label) onRename(label);
  };
  return <Input label={`Name of lane ${lane.key}`} value={v} onChangeText={setV} onBlur={commit} onSubmitEditing={commit} maxLength={40} style={{ flex: 1, minWidth: 140 }} />;
}

export function LanesTab() {
  const t = useTheme();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["lanes"], queryFn: () => api.lanes() });
  const scope = useQuery({ queryKey: ["lane-scope"], queryFn: async () => (await ext().laneScope?.().catch(() => null)) ?? null });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [color, setColor] = useState<string | null>(null);
  const lanes = q.data?.length ? q.data : DEFAULT_LANES;
  const deletable = caps().builtin_lanes_deletable === true;

  /** One write, then everything that shows lanes reloads. */
  const change = async (write: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError("");
    try { await write(); } catch (e) { setError(msg(e)); }
    finally { setBusy(false); await qc.invalidateQueries(); }
  };
  const move = (i: number, j: number) => {
    const keys = lanes.map((l) => l.key);
    [keys[i], keys[j]] = [keys[j], keys[i]];
    void change(() => api.reorderLanes(keys));
  };
  const add = () => {
    const label = name.trim();
    if (!label) return;
    void change(async () => { await api.addLane(label, color); setName(""); setColor(null); });
  };

  return (
    <View style={{ gap: 8 }}>
      {scope.data ? <P>{scope.data}</P> : null}
      <P tone="hint">Lanes group the events in the namespace you are viewing. Hiding a lane keeps it out of the graph, feed and pickers; its events stay. A lane with events can't be deleted{deletable ? "" : ", and the built-in lanes can only be hidden"}.</P>
      <Result text={error} error />
      <View role="list" aria-label="Lanes" style={{ gap: 6 }}>
        {lanes.map((l, i) => {
          const look = laneLook(lanes, l.key, t);
          return (
            <View role="listitem" key={l.key} aria-label={l.label} style={{ flexDirection: "row", gap: 6, alignItems: "center", flexWrap: "wrap", opacity: l.hidden ? 0.6 : 1 }}>
              <Swatch color={look.color} label={`Color of ${l.label}`} onPick={(c) => void change(() => api.updateLane(l.key, { color: c }))} />
              <LaneName lane={l} onRename={(label) => void change(() => api.updateLane(l.key, { label }))} />
              <Tag text={l.builtin ? "built-in" : "custom"} />
              {/* the buttons wrap together, so a phone gets the name on one line and the buttons on the next */}
              <View style={{ flexDirection: "row", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
              <Btn text="↑" label={`Move ${l.label} up`} onPress={() => move(i, i - 1)} disabled={i === 0 || busy} />
              <Btn text="↓" label={`Move ${l.label} down`} onPress={() => move(i, i + 1)} disabled={i === lanes.length - 1 || busy} />
              <Btn text={l.hidden ? "Show" : "Hide"} onPress={() => void change(() => api.updateLane(l.key, { hidden: !l.hidden }))} />
              {l.color ? <Btn text="Reset color" onPress={() => void change(() => api.updateLane(l.key, { color: null }))} /> : null}
              {l.builtin && !deletable ? null : <Btn text="Delete" tone="danger" onPress={async () => {
                if (await confirm(`Delete the lane "${l.label}"? This can't be undone.`, "Delete")) void change(() => api.deleteLane(l.key));
              }} />}
              </View>
            </View>
          );
        })}
      </View>
      <View role="form" aria-label="Add a lane" style={{ flexDirection: "row", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        <Swatch color={color ?? t.newLanes[0]} label="Color for the new lane" onPick={setColor} />
        <Input label="Name of the new lane" placeholder="New lane, e.g. Gifts" value={name} onChangeText={setName} onSubmitEditing={add} maxLength={40} style={{ flex: 1, minWidth: 160 }} />
        <Btn text="Add lane" tone="primary" onPress={add} disabled={busy} />
      </View>
      {q.error ? <Text style={{ color: t.danger }}>{msg(q.error)}</Text> : null}
      <OverlayLanes />
    </View>
  );
}
