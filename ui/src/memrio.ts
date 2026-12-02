// This install's connection to a memr.io account (activation): connecting is optional, memr works fully without it. What the
// connection adds is the tunnel, which lets Claude reach this install from anywhere (the self-hosted plan). The service does
// the work (see `memrd activate`); this is the Settings tab's side of it.

export interface PendingCode { user_code: string; url: string; /** Unix seconds. */ expires: number }

/** What `GET /api/memrio` answers. */
export interface ConnectionView {
  /** This build can check licenses (it has memr.io's issuer key). */
  available: boolean;
  state: "none" | "active" | "grace" | "read_only" | "invalid";
  plan: string | null;
  /** The license lets memr.io carry this install's traffic. */
  tunnel: boolean;
  /** Unix seconds when the license expires (it renews by itself well before). */
  expires: number | null;
  pending: PendingCode | null;
  error: string | null;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    cache: "no-store",
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const b = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error((b.problems ?? [res.statusText]).join("; ")), { status: res.status });
  return b as T;
}

/** `null`: this deployment has no connection to show. */
export async function connectionView(): Promise<ConnectionView | null> {
  try { return await call<ConnectionView>("GET", "/api/memrio"); }
  catch (e) { if ((e as { status?: number }).status === 404) return null; throw e; }
}
export const startConnecting = (): Promise<ConnectionView> => call("POST", "/api/memrio/start");
export const disconnect = (localOnly = false): Promise<ConnectionView> => call("POST", "/api/memrio/deactivate", { local_only: localOnly });

const day = 86400;
const date = (secs: number) => new Date(secs * 1000).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });

/** What to show for a view, as plain words (the tab draws them). */
export function describeConnection(v: ConnectionView, now: number): {
  headline: string; details: string[]; canConnect: boolean; canDisconnect: boolean; waiting: boolean;
} {
  const waiting = v.pending !== null && v.pending.expires > now;
  if (v.state === "none") {
    return {
      headline: waiting ? "Waiting for you to approve this install at memr.io." : "Not connected to memr.io.",
      details: waiting ? [] : ["memr works fully without a connection. Connecting links this install to your memr.io account, which is what lets Claude reach it from anywhere."],
      canConnect: v.available && !waiting, canDisconnect: false, waiting,
    };
  }
  if (v.state === "invalid") {
    return { headline: "The saved license is not valid for this install.", details: [v.error ?? ""].filter(Boolean), canConnect: v.available && !waiting, canDisconnect: true, waiting };
  }
  const left = (v.expires ?? now) - now;
  const details = [`Plan: ${v.plan ?? "free"}.`, v.tunnel ? "Tunnel: on. Claude can reach this install through memr.io." : "Tunnel: off. It comes with the self-hosted plan on your memr.io account."];
  if (v.state === "active") details.push(`The license renews by itself; it is good until ${date(v.expires ?? now)}.`);
  if (v.state === "grace") details.push(`The license expired ${Math.max(1, Math.round(-left / day))} days ago and could not be renewed. Everything still works; check this install can reach memr.io.`);
  if (v.state === "read_only") details.push(`The license expired ${Math.max(1, Math.round(-left / day))} days ago and could not be renewed, so this install is read-only: everything is still here and readable, nothing is deleted. It works again as soon as it renews.`);
  return {
    headline: v.state === "active" ? "Connected to memr.io." : v.state === "grace" ? "Connected, but the license needs renewing." : "The license has lapsed.",
    details, canConnect: false, canDisconnect: true, waiting: false,
  };
}
