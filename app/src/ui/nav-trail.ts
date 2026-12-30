// The app-wide trail of addresses behind Back (core/nav-history.ts): the shell records each address shown, a screen's Back
// goes to the one before.
import { useGlobalSearchParams, usePathname, useRouter, useSegments } from "expo-router";
import { useEffect, useSyncExternalStore } from "react";
import { Platform } from "react-native";
import { backTo, hrefOf, segmentParams, visit, type Trail } from "../core/nav-history";

let trail: Trail = [];
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => (listeners.add(f), () => { listeners.delete(f); });

/** Called once, in the shell: adds each address shown to the trail. */
export function useRecordTrail() {
  const path = usePathname();
  const params = useGlobalSearchParams();
  const segments = useSegments();
  const href = hrefOf(path, params, segmentParams(segments));
  useEffect(() => {
    const next = visit(trail, href);
    if (next === trail) return;
    trail = next;
    listeners.forEach((f) => f());
  }, [href]);
}

/** The browser's own count of the page on screen, where it has one: an address that only sent the person on (an old link, an emailed invite) is
 *  in the trail but was never a visit, and going back past the first would leave the app. */
const visitNo = (): number | undefined => (globalThis as { navigation?: { currentEntry?: { index: number } | null } }).navigation?.currentEntry?.index;
const firstVisit = visitNo();

/** Leaves a page or sheet opened over another: to what was there before, or to the to-dos when it was opened from outside. `pages`: how many
 *  to leave at once (2: a sheet and the page it was about, which is no more). */
export function useLeave(): (pages?: unknown) => void {
  const router = useRouter();
  return (pages) => {
    const n = typeof pages === "number" ? pages : 1; // (a press hands over its event)
    if (Platform.OS !== "web") return n > 1 ? router.dismiss(n) : router.back();
    const now = visitNo();
    const can = Math.min(trail.length - 1, now === undefined || firstVisit === undefined ? Infinity : now - firstVisit);
    if (can < 1) return router.replace("/todos");
    window.history.go(-Math.min(n, can));
  };
}

/** Back to the address shown before this one, or null when there is none. On the web it is the browser's own Back, so the
 *  two never disagree; elsewhere it opens that address (and the trail, seeing it again, steps back). */
export function useBack(): (() => void) | null {
  const router = useRouter();
  const to = useSyncExternalStore(subscribe, () => backTo(trail), () => null);
  if (!to) return null;
  return () => {
    if (Platform.OS === "web" && typeof window !== "undefined") window.history.back();
    else router.navigate(to as never);
  };
}
