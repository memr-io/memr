// The order chosen for each kind of event list, shared by every page that shows one and kept on this device (the browser's
// storage on the web, for the session in the phone app), like the lane picker's choice.
import { useSyncExternalStore } from "react";
import { Platform } from "react-native";
import { orderKey } from "../core/event-order";

const chosen = new Map<string, boolean>();
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

function current(list: string): boolean {
  if (!chosen.has(list)) {
    let on = false;
    if (Platform.OS === "web") try { on = globalThis.localStorage?.getItem(orderKey(list)) === "1"; } catch { /* no storage: the default */ }
    chosen.set(list, on);
  }
  return chosen.get(list)!;
}

function choose(list: string, on: boolean) {
  chosen.set(list, on);
  if (Platform.OS === "web") try { globalThis.localStorage?.setItem(orderKey(list), on ? "1" : "0"); } catch { /* private mode: this session only */ }
  for (const l of listeners) l();
}

/** Whether this kind of list runs newest first, and the switch for it. */
export function useNewestFirst(list: string): [boolean, () => void] {
  const get = () => current(list);
  const on = useSyncExternalStore(subscribe, get, get);
  return [on, () => choose(list, !on)];
}
