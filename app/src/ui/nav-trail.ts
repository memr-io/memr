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

/** Leaves a page or sheet opened over another: to what was there before, or to the to-dos when it was opened from outside. */
export function useLeave(): () => void {
  const router = useRouter();
  const back = useBack();
  if (Platform.OS !== "web") return () => router.back();
  return back ?? (() => router.replace("/todos"));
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
