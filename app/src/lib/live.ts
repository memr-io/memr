// Live updates: the server announces every change (Supabase Realtime in the hosted app, a stream on node1) and the page
// refreshes what is on screen. This decides *when*: a burst of events is one refresh; none runs while the person's own load
// is in flight (it is deferred, not dropped) or while a form is being filled in; one never overlaps another.

export interface LiveOptions {
  /** Refresh what is on screen, quietly. Throwing leaves the update pending for the next trigger. */
  run(): Promise<void>;
  /** False while a refresh must wait: a navigation is loading, or a form is in progress. */
  canRun(): boolean;
  debounceMs?: number;
  /** After a failed refresh: first retry delay (doubles each failure up to 30s). Default 2s. */
  retryMs?: number;
}

export interface Live {
  /** Something changed: refresh soon. */
  notify(): void;
  /** What blocked a refresh is over (a load finished, a form closed): run the deferred one. */
  settled(): void;
  /** True if a refresh is waiting or running. */
  readonly pending: boolean;
}

export function createLive(o: LiveOptions): Live {
  let dirty = false;
  let running = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = (ms = o.debounceMs ?? 400) => { clearTimeout(timer); timer = setTimeout(tick, ms); };
  async function tick() {
    if (!dirty || running) return;
    if (!o.canRun()) return; // deferred: settled() runs it
    dirty = false;
    running = true;
    try { await o.run(); failures = 0; }
    catch { dirty = true; failures++; /* try again later, backing off, so an offline phone does not hammer */ }
    finally { running = false; if (dirty && o.canRun()) schedule(failures ? Math.min((o.retryMs ?? 2000) * 2 ** (failures - 1), 30_000) : undefined); }
  }
  return {
    notify() { dirty = true; schedule(); },
    settled() { if (dirty) schedule(); },
    get pending() { return dirty || running; },
  };
}
