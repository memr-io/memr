// Which host the app runs against. The self-hosted web build talks to memrd's /api; `EXPO_PUBLIC_MEMR_HOST=mock` builds it against
// ui/'s fixture-backed mock client (ui/harness/tasks-mock-api.ts) for the browser tests, loaded as its own chunk so a normal build
// never fetches it.
import { configureHost, type Capabilities } from "./shared";
import { startSelfHost } from "./selfhost";

export async function startHost(): Promise<Capabilities> {
  if (process.env.EXPO_PUBLIC_MEMR_HOST === "mock") {
    const m = await import("../../../ui/harness/tasks-mock-api");
    const init = (globalThis as { __mockInit?: { pictures?: boolean } }).__mockInit;
    const caps: Capabilities = { mode: "selfhost", version: "0.0.0-mock", pictures: init?.pictures === true, undo: true };
    configureHost({ api: m.api, caps, ext: { watch: m.watchEntries, invalidate: m.invalidateData } });
    return caps;
  }
  return startSelfHost();
}
