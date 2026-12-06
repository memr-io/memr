// Wraps a backend so every tool call is counted: calls, result bytes, empty searches, and the text returned (to judge a hit).
export function counted(backend) {
  const m = { calls: 0, bytes: 0, emptySearches: 0, seen: [], tools: [] };
  return {
    metrics: m,
    async call(tool, args = {}) {
      const r = await backend.call(tool, args);
      m.calls++;
      m.bytes += Buffer.byteLength(r.text, 'utf8');
      m.tools.push(tool);
      m.seen.push(r.text);
      if (tool === 'search' && args.query && isEmptySearch(r)) m.emptySearches++;
      return r;
    },
  };
}

// A real search answers {"results":[...]}; an empty one has an empty list. An error answer is not an empty search.
export function isEmptySearch(r) {
  if (r.isError) return false;
  const j = parse(r.text);
  return Array.isArray(j?.results) && j.results.length === 0;
}

export function parse(text) {
  try { return JSON.parse(text); } catch { return null; }
}
