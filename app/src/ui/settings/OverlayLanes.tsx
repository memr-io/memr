// Overlay lanes (only where the deployment offers some, ext().overlays): lanes kept outside the namespace that a person can lay
// over its timeline, read-only. Add or remove one, hide or show it, move it up or down, give it a color of your own.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { ext, type OverlayLane } from "../../core/shared";
import { Btn, Tag } from "../bits";
import { usePhone } from "../phone";
import { useTheme } from "../theme";
import { P, Result, msg } from "./bits";
import { RowMenu } from "./RowMenu";
import { Swatch } from "./Swatch";

const byPosition = (a: OverlayLane, b: OverlayLane) => (a.position ?? 0) - (b.position ?? 0) || a.label.localeCompare(b.label);

export function OverlayLanes() {
  const t = useTheme();
  const phone = usePhone();
  const qc = useQueryClient();
  const overlays = ext().overlays;
  const q = useQuery({ queryKey: ["overlay-lanes"], enabled: !!overlays, queryFn: () => overlays!.list() });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (!overlays) return null;
  const all = q.data ?? [];
  const added = all.filter((l) => l.added).sort(byPosition);
  const offered = all.filter((l) => !l.added).sort((a, b) => (a.group ?? "").localeCompare(b.group ?? "") || a.label.localeCompare(b.label));

  const change = async (write: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError("");
    try { await write(); } catch (e) { setError(msg(e)); }
    finally { setBusy(false); await qc.invalidateQueries({ queryKey: ["overlay-lanes"] }); await qc.invalidateQueries({ queryKey: ["overlay-events"] }); }
  };
  /** Swap two added lanes, writing every position so the order is whole. */
  const move = (i: number, j: number) => {
    const order = added.map((l) => l.id);
    [order[i], order[j]] = [order[j], order[i]];
    void change(async () => { for (const [k, id] of order.entries()) await overlays.set(id, { position: k }); });
  };
  const name = (l: OverlayLane) => (l.group ? `${l.label} (${l.group})` : l.label);

  return (
    <View role="region" aria-label="Overlay lanes" style={{ gap: 8, marginTop: 16 }}>
      <Text role="heading" aria-level={3} style={{ color: t.ink, fontSize: 16, fontWeight: "600" }}>Overlay lanes</Text>
      <P tone="hint">Lanes from outside this namespace that you can lay over its timeline. They are read-only: they show under your own lanes and change nothing here.</P>
      <Result text={error} error />
      {added.length ? (
        <View role="list" aria-label="Overlay lanes added" style={{ gap: 6 }}>
          {added.map((l, i) => (
            <View role="listitem" key={l.id} aria-label={name(l)} style={{ flexDirection: "row", gap: 6, alignItems: "center", flexWrap: "wrap", opacity: l.shown ? 1 : 0.6 }}>
              <Swatch color={l.color ?? t.muted} label={`Color of ${name(l)}`} onPick={(c) => void change(() => overlays.set(l.id, { color: c }))} />
              <Text style={{ color: t.ink, flex: 1, minWidth: 140 }}>{name(l)}</Text>
              {l.shown ? null : <Tag text="hidden" />}
              {phone ? <RowMenu name={l.label} busy={busy} actions={[
                i > 0 && { id: "up", title: "Move up", run: () => move(i, i - 1) },
                i < added.length - 1 && { id: "down", title: "Move down", run: () => move(i, i + 1) },
                { id: "hide", title: l.shown ? "Hide" : "Show", run: () => void change(() => overlays.set(l.id, { shown: !l.shown })) },
                { id: "reset", title: "Reset color", run: () => void change(() => overlays.set(l.id, { color: null })) },
                { id: "remove", title: "Remove", danger: true, run: () => void change(() => overlays.remove(l.id)) },
              ]} /> : (
                <View style={{ flexDirection: "row", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  <Btn text="↑" label={`Move ${l.label} up`} onPress={() => move(i, i - 1)} disabled={i === 0 || busy} />
                  <Btn text="↓" label={`Move ${l.label} down`} onPress={() => move(i, i + 1)} disabled={i === added.length - 1 || busy} />
                  <Btn text={l.shown ? "Hide" : "Show"} label={`${l.shown ? "Hide" : "Show"} ${l.label}`} onPress={() => void change(() => overlays.set(l.id, { shown: !l.shown }))} />
                  <Btn text="Reset color" label={`Reset the color of ${l.label}`} onPress={() => void change(() => overlays.set(l.id, { color: null }))} />
                  <Btn text="Remove" label={`Remove ${l.label}`} onPress={() => void change(() => overlays.remove(l.id))} />
                </View>
              )}
            </View>
          ))}
        </View>
      ) : <P tone="hint">None added yet.</P>}
      {offered.length ? (
        <View role="list" aria-label="Overlay lanes on offer" style={{ gap: 6 }}>
          {offered.map((l) => (
            <View role="listitem" key={l.id} aria-label={name(l)} style={{ flexDirection: "row", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
              <Text style={{ color: t.ink, flex: 1, minWidth: 140 }}>{name(l)}{l.events != null ? <Text style={{ color: t.muted }}>{`  ${l.events} event${l.events === 1 ? "" : "s"}`}</Text> : null}</Text>
              <Btn text="Add" label={`Add ${l.label}`} tone="primary" disabled={busy} onPress={() => void change(() => overlays.set(l.id, { shown: true, position: added.length }))} />
            </View>
          ))}
        </View>
      ) : null}
      {q.error ? <Text style={{ color: t.danger }}>{msg(q.error)}</Text> : null}
    </View>
  );
}
