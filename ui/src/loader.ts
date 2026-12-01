// One place that runs a view's data load, so that:
//  - only the newest load for a view may draw (an older answer that arrives late is dropped, never drawn over a newer one);
//  - a load that fails or hangs ends in an error with a Retry, never in a permanent "Loading…";
//  - a quiet refresh (live updates) never shows a loading state, never runs on top of a load the person started, and never
//    replaces what is on screen with an error.
// A Loader is one slot (the main view, the side panel, the graph's window): loads in different slots do not cancel each other.
import { TimeoutError, withTimeout } from "./net.js";

export type LoadResult = "ok" | "failed" | "stale" | "skipped";

export interface RunOptions<T> {
  /** Put up the loading state. Not called for a quiet load, and not when `ok` can be drawn from a cache. */
  loading?: () => void;
  /** Draw. Called only if this is still the newest load of the slot. */
  ok: (data: T) => void;
  /** Draw the error. `retry` runs the same load again, as a person-started one. Not called for a quiet load. */
  fail: (err: Error, retry: () => void) => void;
  /** A refresh nobody asked for: no loading state, no error, skipped while the person's own load is running. */
  quiet?: boolean;
  /** Names the request in the timeout message ("The to-do list took too long…"). */
  what?: string;
}

export class Loader {
  private seq = 0;
  private controller: AbortController | null = null;
  private userLoads = 0;
  private listeners = new Set<() => void>();

  constructor(private timeoutMs: () => number = () => 15_000) {}

  /** A load the person started is in flight (quiet refreshes are not counted). */
  get busy(): boolean { return this.userLoads > 0; }

  /** Call `fn` whenever the slot goes from busy to idle (so a deferred quiet refresh can run). Returns an unsubscribe. */
  onIdle(fn: () => void): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  /** Drop whatever is in flight: its answer will not be drawn. */
  cancel(): void { this.seq++; this.controller?.abort(); this.controller = null; this.settle(); }

  async run<T>(fetcher: (signal: AbortSignal) => Promise<T>, o: RunOptions<T>): Promise<LoadResult> {
    if (o.quiet && this.busy) return "skipped";
    const mine = ++this.seq;
    this.controller?.abort();
    const controller = (this.controller = new AbortController());
    const user = !o.quiet;
    if (user) { this.userLoads = 1; o.loading?.(); }
    else this.userLoads = 0;
    const retry = () => { void this.run(fetcher, { ...o, quiet: false }); };
    try {
      const data = await withTimeout(fetcher(controller.signal), this.timeoutMs(), o.what);
      if (mine !== this.seq) return "stale";
      o.ok(data);
      return "ok";
    } catch (e) {
      if (mine !== this.seq) return "stale";
      controller.abort(); // a hung request is let go
      if (!o.quiet) o.fail(e instanceof Error ? e : new Error(String(e)), retry);
      return "failed";
    } finally {
      if (mine === this.seq) { this.controller = null; this.settle(); }
    }
  }

  private settle() {
    const was = this.userLoads;
    this.userLoads = 0;
    if (was) for (const fn of [...this.listeners]) fn();
  }
}

/** The message a person should see for a failed load. */
export const errorText = (e: Error): string => (e instanceof TimeoutError ? e.message : e.message || "Something went wrong.");
