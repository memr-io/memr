// A host page can bring its own data client: a script loaded before the app sets `globalThis.__memrHost` to a function that
// resolves to what configureHost takes. The app then configures its own copy of the host (ui/src/host.ts) with it, so a
// deployment (memr.io) can build its client separately and the app needs no knowledge of how it works.
import type { Capabilities, Extensions } from "./shared";
import type { Api } from "../../../ui/src/api.js";

export interface EmbeddedHost {
  api: Api;
  caps: Capabilities;
  ext?: Extensions;
  /** Entries can be marked private (only in shared namespaces). */
  canPrivate?: boolean;
}

export function embeddedHost(): (() => Promise<EmbeddedHost>) | undefined {
  return (globalThis as { __memrHost?: () => Promise<EmbeddedHost> }).__memrHost;
}
