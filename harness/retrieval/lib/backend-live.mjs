// Talks to a real memrd over HTTP (MCP tools/call). Loopback only, and only for a memrd started with MEMR_AUTH=none:
// it sends no credentials, and it writes: the fixture notes are added (names carry a run tag so they never collide with
// existing entries) and deleted again when the run ends.
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function assertLoopback(url) {
  const u = new URL(url);
  if (u.protocol !== 'http:' || !LOOPBACK.has(u.hostname)) {
    throw new Error(`--live only talks to a memrd on this machine (http://127.0.0.1:PORT/mcp), not ${u.origin}`);
  }
  return u;
}

export async function liveBackend(url, fixture, tag = Math.random().toString(36).slice(2, 7), settleMs = 8000) {
  assertLoopback(url);
  let id = 0;
  const rpc = async (tool, args) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name: tool, arguments: args } }),
    });
    if (!res.ok) throw new Error(`memrd answered HTTP ${res.status} (is it running with MEMR_AUTH=none?)`);
    const j = await res.json();
    if (j.error) throw new Error(`memrd: ${j.error.message}`);
    return { text: j.result.content.map((c) => c.text).join(''), isError: !!j.result.isError };
  };
  // Seed. The real id comes back from add; strategies and questions use the fixture's ids, mapped here.
  const map = {}, created = [];
  try {
    for (const n of fixture.notes) {
      const r = await rpc('add', { kind: n.kind, name: `${n.name} ${tag}`, detail: n.detail });
      const j = JSON.parse(r.text);
      if (r.isError || !j.id) throw new Error(`seeding ${n.id} failed: ${r.text}`);
      map[n.id] = j.id; created.push(j.id);
    }
  } catch (e) { await cleanup(); throw e; }
  // memrd embeds new entries in a background queue: until that finishes a note can only be found by its words, not its
  // meaning, and the first questions would measure the delay instead of the layout. Wait (0 = do not, e.g. MEMR_EMBEDDINGS=off).
  if (settleMs > 0) await new Promise((r) => setTimeout(r, settleMs));
  const back = Object.fromEntries(Object.entries(map).map(([k, v]) => [v, k]));
  async function cleanup() {
    for (const c of created.splice(0)) await rpc('update', { id: c, delete: true }).catch(() => {});
  }
  return {
    notes: map,
    async call(tool, args = {}) {
      const a = { ...args };
      if (tool === 'get' && map[a.id]) a.id = map[a.id];
      const r = await rpc(tool, a);
      return { ...r, text: r.text };
    },
    back,
    cleanup,
  };
}
