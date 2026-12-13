// Which host the app runs against. The self-hosted web build talks to memrd's /api; `EXPO_PUBLIC_MEMR_HOST=mock` builds it against
// the fixture-backed mock client (e2e/mock/tasks-mock-api.ts) for the browser tests, loaded as its own chunk so a normal build
// never fetches it. A host page can also bring its own client (embedded.ts): memr.io does.
import { configureHost, type Capabilities } from "./shared";
import { setCanPrivate } from "./editing";
import { embeddedHost } from "./embedded";
import { startSelfHost } from "./selfhost";

export async function startHost(): Promise<Capabilities> {
  const embedded = embeddedHost();
  if (embedded) {
    const h = await embedded();
    configureHost({ api: h.api, caps: h.caps, ext: h.ext });
    setCanPrivate(h.canPrivate === true);
    return h.caps;
  }
  if (process.env.EXPO_PUBLIC_MEMR_HOST === "mock") {
    const m = await import("../../e2e/mock/tasks-mock-api");
    const init = (globalThis as { __mockInit?: { pictures?: boolean } }).__mockInit;
    const caps: Capabilities = { mode: "selfhost", version: "0.0.0-mock", pictures: init?.pictures === true, undo: true };
    configureHost({ api: m.api, caps, ext: { watch: m.watchEntries, invalidate: m.invalidateData } });
    if (process.env.EXPO_PUBLIC_MEMR_TOUR === "1") void import("../../e2e/mock/tour").then((t) => t.startTour());
    return caps;
  }
  return startSelfHost();
}
