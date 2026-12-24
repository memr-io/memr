// The timeline's lane picker (see core/lane-filter.ts): one chip per lane with events, in the lane's color, a checkbox each.
// The list, the graph and the calendar share one choice, kept on this device (the browser's storage on the web, for the
// session in the phone app). The row wraps, so a phone shows every lane.
import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { LANES_OFF_KEY, allLanesOff, pickerLanes, readLanesOff, toggleLane, writeLanesOff } from "../core/lane-filter";
import { laneLook } from "../core/lanes";
import { api, type LaneDef } from "../core/shared";
import { size, useTheme } from "./theme";

function load(): Set<string> {
  if (Platform.OS !== "web") return new Set();
  try { return readLanesOff(globalThis.localStorage?.getItem(LANES_OFF_KEY)); } catch { return new Set(); }
}

let off: Set<string> | null = null;
const listeners = new Set<() => void>();
const current = () => (off ??= load());

function setOff(next: Set<string>) {
  off = next;
  if (Platform.OS === "web") try { globalThis.localStorage?.setItem(LANES_OFF_KEY, writeLanesOff(next)); } catch { /* private mode: this session only */ }
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** The lanes turned off in the picker, shared by the timeline's views. */
export function useLanesOff(): Set<string> {
  return useSyncExternalStore(subscribe, current, current);
}

export const setLanesOff = setOff;
export const switchLane = (key: string) => setOff(toggleLane(current(), key));

/** The lanes to offer: those with events, in order. */
export function usePickerLanes(lanes: LaneDef[], seen: Iterable<string> = []): LaneDef[] {
  const m = useQuery({ queryKey: ["manifest"], queryFn: () => api.manifest(), staleTime: 60_000 });
  return pickerLanes(lanes, [...(m.data?.lanes ?? []).filter((l) => l.count > 0).map((l) => l.lane), ...seen]);
}

/** The row of lane chips. `seen`: the lanes of the events the view has loaded, offered even before the namespace's own list
 * of lanes with events has come (or when it is behind). */
export function LanePicker({ lanes, seen = [] }: { lanes: LaneDef[]; seen?: Iterable<string> }) {
  const t = useTheme();
  const offNow = useLanesOff();
  const shown = usePickerLanes(lanes, seen);
  if (!shown.length) return null;
  const every = (text: string, next: () => Set<string>) => (
    <Pressable role="button" onPress={() => setOff(next())} hitSlop={4}>
      <Text style={{ color: t.accent, fontSize: size.small, textDecorationLine: "underline" }}>{text}</Text>
    </Pressable>
  );
  return (
    <View role="group" aria-label="Lanes shown" style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
      {shown.map((l) => {
        const look = laneLook(lanes, l.key, t);
        const on = !offNow.has(l.key);
        return (
          <Pressable key={l.key} role="checkbox" aria-checked={on} aria-label={look.label} hitSlop={4}
            onPress={() => switchLane(l.key)}
            // react-native-web presses only buttons with Space; a checkbox takes it too (Enter works already)
            {...({ onKeyDown: (e: { key: string; repeat?: boolean; preventDefault(): void }) => {
              if (e.key !== " " && e.key !== "Spacebar") return;
              e.preventDefault();
              if (!e.repeat) switchLane(l.key);
            } } as object)}
            style={(({ focused }: { focused?: boolean }) => ({
              flexDirection: "row", alignItems: "center", gap: 6, minHeight: 30, paddingLeft: 8, paddingRight: 10,
              borderWidth: 1, borderRadius: 999, borderColor: on ? look.color : t.grid, opacity: on ? 1 : 0.55,
              outlineStyle: focused ? "solid" : undefined, outlineWidth: focused ? 2 : 0, outlineColor: t.accent, outlineOffset: 1,
            })) as never}>
            {/* the swatch doubles as the box: filled when the lane shows, an outline when it is off */}
            <View style={{ width: 10, height: 10, borderRadius: 2, borderWidth: 1.5, borderColor: look.color, backgroundColor: on ? look.color : "transparent" }} />
            <Text style={{ color: t.ink2, fontSize: size.small, textDecorationLine: on ? "none" : "line-through" }}>{look.label}</Text>
          </Pressable>
        );
      })}
      {shown.some((l) => !offNow.has(l.key)) ? every("Hide all lanes", () => allLanesOff(offNow, shown)) : null}
      {shown.some((l) => offNow.has(l.key)) ? every("Show all lanes", () => new Set()) : null}
    </View>
  );
}
