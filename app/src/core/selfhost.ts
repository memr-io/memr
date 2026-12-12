// The self-hosted host: memrd's same-origin /api, with what this install offers read from GET /api/config (as ui/src/entry.ts).
import { configureHost, createApi, displayName, type Capabilities } from "./shared";

let started: Promise<Capabilities> | null = null;

/** Configure the host once; every screen waits on the same promise. */
export function startSelfHost(): Promise<Capabilities> {
  started ??= (async () => {
    const caps: Capabilities = await fetch("/api/config").then((r) => r.json()).catch(() => ({ mode: "selfhost" }));
    // the install's own name is the tab's title (the header shows it too); unset, "memr"
    if (typeof document !== "undefined") document.title = displayName(caps);
    configureHost({
      api: createApi(),
      caps,
      ext: {
        async signOut() {
          await fetch("/logout", { method: "POST" }).catch(() => {});
          globalThis.location?.assign("/login");
        },
      },
    });
    return caps;
  })();
  return started;
}
