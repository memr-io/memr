// What a self-hosted install says about itself (its version, from the service's /api/config).
/** Ask the service whether a newer release exists (it asks the image registry; only ever called by a button press). */
export async function checkForUpdate(): Promise<{ current: string; latest: string | null; update_available: boolean }> {
  const res = await fetch("/api/update-check", { method: "POST" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body.problems ?? [res.statusText]).join("; "));
  return body;
}

/** What this install is: its version (from the service's /api/config). */
export const about = (): Promise<{ version: string | null }> =>
  fetch("/api/config").then((r) => r.json()).then((c) => ({ version: typeof c.version === "string" ? c.version : null })).catch(() => ({ version: null }));


/** The bearer token MCP clients send (signed in only). `null` when this install has none to show (it needs no sign-in). */
export async function connectToken(): Promise<string | null> {
  const res = await fetch("/api/connect", { cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(res.statusText || `error ${res.status}`);
  const b = await res.json();
  return typeof b.token === "string" ? b.token : null;
}
