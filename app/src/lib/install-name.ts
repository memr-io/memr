// The name a self-hosted install goes by, shown as the app's title: the header's brand text and the browser tab. The service
// keeps it (`install.json`, served in `GET /api/config` as `name`); unset, the app says "memr". Only the self-hosted host
// (core/selfhost.ts) and Settings > About use this, so a hosted deployment keeps its own title.

/** What the app is called when the install has no name of its own. */
export const DEFAULT_NAME = "memr";
/** The longest name the service accepts, in characters (memr-server `install::MAX_CHARS`). */
export const MAX_NAME = 60;

/** The title to show for what `/api/config` said: its `name` if it is a non-empty string, else the default. */
export function displayName(config: { name?: unknown } | null | undefined): string {
  const n = config?.name;
  return typeof n === "string" && n.trim() ? n.trim() : DEFAULT_NAME;
}

/** Store a new name (empty: back to the default). Answers what the service now has. */
export async function setInstallName(name: string): Promise<string | null> {
  const res = await fetch("/api/install/name", {
    method: "PUT",
    cache: "no-store",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const b = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((b.problems ?? [res.statusText]).join("; "));
  return typeof b.name === "string" ? b.name : null;
}
