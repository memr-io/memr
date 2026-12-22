// Small, dependency-free helpers for talking to the network without ever waiting forever.

export class TimeoutError extends Error {
  constructor(what = "The request", ms = 0) {
    super(`${what.charAt(0).toUpperCase()}${what.slice(1)} took too long${ms ? ` (over ${Math.round(ms / 1000)}s)` : ""}. Check your connection and try again.`);
    this.name = "TimeoutError";
  }
}

/** Whether nothing answered at all, as opposed to an answer that says no (an ApiError; one with status 0 had no answer). */
export function unreached(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  const { status } = e as { status?: number };
  return status === 0 || (!status && (e.name === "TimeoutError" || /network|failed to fetch|load failed|took too long/i.test(e.message)));
}

/** Reject if `p` has not settled within `ms`. The underlying work is not cancelled (pass an AbortSignal for that); its result is dropped. */
export function withTimeout<T>(p: Promise<T>, ms: number, what?: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new TimeoutError(what, ms)), ms); });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/**
 * A `fetch` that aborts after `ms` (and when the caller's own signal aborts). Handed to supabase-js as `global.fetch`,
 * so every REST call, RPC, function call and auth refresh has a deadline instead of hanging on a stalled mobile connection.
 */
export function fetchWithTimeout(ms: number, base: typeof fetch = (...a) => fetch(...a)): typeof fetch {
  return (input, init) => {
    const controller = new AbortController();
    const outer = init?.signal;
    const onAbort = () => controller.abort(outer?.reason);
    if (outer) { if (outer.aborted) controller.abort(outer.reason); else outer.addEventListener("abort", onAbort, { once: true }); }
    const timer = setTimeout(() => controller.abort(new TimeoutError("The request", ms)), ms);
    return base(input, { ...init, signal: controller.signal })
      .catch((e) => { throw controller.signal.reason instanceof TimeoutError ? controller.signal.reason : e; })
      .finally(() => { clearTimeout(timer); outer?.removeEventListener("abort", onAbort); });
  };
}

/**
 * Share one in-flight load between callers and keep the result until it is invalidated, so the several reads that each
 * need "all events" (manifest, feed, graph, birth date, planned events) cost one scan instead of one each.
 * A failed load is not kept. `invalidate()` drops the result; a load already in flight when it is called is not reused.
 */
export function sharedLoad<T>(load: () => Promise<T>): { get(): Promise<T>; invalidate(): void } {
  let current: { p: Promise<T>; gen: number } | null = null;
  let gen = 0;
  return {
    get() {
      if (current && current.gen === gen) return current.p;
      const mine = { p: undefined as unknown as Promise<T>, gen };
      mine.p = load().catch((e) => { if (current === mine) current = null; throw e; });
      current = mine;
      return mine.p;
    },
    invalidate() { gen++; current = null; },
  };
}
