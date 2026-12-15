// Live updates: the service says something changed (the host's watch, else on a self-hosted install memrd's /api/stream) and what is on screen is read
// again, quietly. lib/live.ts decides when: a burst is one refresh, none runs while the person's own save is in flight or a
// form is open (deferred, not dropped), and one never overlaps another.
import { useQueryClient } from "@tanstack/react-query";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef } from "react";
import { AppState, Platform } from "react-native";
import { createLive } from "../lib/live.js";
import { caps, ext } from "./shared";

/** How many forms are open; a refresh waits until there are none. */
let formsOpen = 0;
const waiting = new Set<() => void>();

/** Mark a screen as a form being filled in, for as long as it is shown. Focus, not mount: the tab navigator keeps a screen
 * mounted after another tab is picked, and a form left that way must not hold refreshes back. */
export function useFormOpen() {
  useFocusEffect(useCallback(() => {
    formsOpen++;
    return () => { formsOpen--; if (!formsOpen) for (const f of waiting) f(); };
  }, []));
}

export function useLiveUpdates() {
  const qc = useQueryClient();
  const down = useRef(false);
  useEffect(() => {
    const live = createLive({
      run: async () => { ext().invalidate?.(); await qc.invalidateQueries(); },
      canRun: () => !formsOpen && qc.isMutating() === 0 && qc.isFetching() === 0,
    });
    const settled = () => live.settled();
    waiting.add(settled);
    const unsubscribe = qc.getQueryCache().subscribe(() => { if (live.pending && qc.isFetching() === 0) live.settled(); });
    const cleanups: (() => void)[] = [unsubscribe, () => waiting.delete(settled)];
    const watch = ext().watch;
    if (watch) watch(() => live.notify(), (s) => { down.current = s === "down"; });
    else if (caps().mode === "selfhost" && Platform.OS === "web" && typeof EventSource !== "undefined") { // memrd's stream
      // Opened only once the page has finished loading: a stream opened while it loads keeps the browser's loading indicator
      // spinning for as long as the stream stays open, which looked like the page was forever updating.
      let stream: EventSource | null = null;
      const open = () => {
        stream = new EventSource("/api/stream");
        let opened = false;
        stream.addEventListener("change", () => live.notify());
        stream.addEventListener("open", () => { if (opened) live.notify(); opened = true; }); // after a dropped connection, catch up
        stream.addEventListener("error", () => { down.current = true; });
      };
      const doc = (globalThis as { document?: { readyState?: string } }).document;
      if (!doc || doc.readyState === "complete") open();
      else {
        globalThis.addEventListener?.("load", open, { once: true });
        cleanups.push(() => globalThis.removeEventListener?.("load", open));
      }
      cleanups.push(() => stream?.close());
    }
    // A phone that slept, or a tab that was hidden, missed things.
    const app = AppState.addEventListener("change", (s) => { if (s === "active") live.notify(); });
    cleanups.push(() => app.remove());
    if (Platform.OS === "web") {
      const online = () => live.notify();
      globalThis.addEventListener?.("online", online);
      cleanups.push(() => globalThis.removeEventListener?.("online", online));
    }
    const poll = setInterval(() => { if (down.current) live.notify(); }, 45_000);
    cleanups.push(() => clearInterval(poll));
    return () => { for (const c of cleanups) c(); };
  }, [qc]);
}
