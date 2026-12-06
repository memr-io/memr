// Scripted retrieval strategies. Each gets the counted backend, the question and `answered(text)`, the stand-in for the
// assistant reading a result and recognising the answer. They parse the real answer shapes:
//   search {query} -> {results:[{id,...}]} (ids only: reading a note costs a get)
//   search {kind}  -> {notes:[{id,name,snippet}]}
//   get {id}       -> {detail, ...}, or an error answer for an unknown id
import { parse } from './metrics.mjs';

const MAX_READS = 3;
const words = (s) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

async function readOne(be, id, answered) {
  const r = await be.call('get', { id });
  return !r.isError && answered(r.text);
}

// Keyword search, then read the top hits until one has the answer.
export async function searchThenGet(be, q, answered) {
  const r = await be.call('search', { query: q.query });
  const ids = (parse(r.text)?.results ?? []).map((x) => x.id).slice(0, MAX_READS);
  if (answered(r.text)) return;
  for (const id of ids) if (await readOne(be, id, answered)) return;
}

// Read the small core note first (when the layout has one); fall back to searchThenGet.
export async function coreFirst(be, q, answered, layout) {
  if (layout.coreId && (await readOne(be, layout.coreId, answered))) return;
  await searchThenGet(be, q, answered);
}

// List the notes (names and snippets, no search), read the ones whose name or snippet shares a word with the query,
// then fall back to searchThenGet.
export async function listThenGet(be, q, answered) {
  const r = await be.call('search', { kind: 'note', limit: 50 });
  const qs = new Set(words(q.query));
  const ids = (parse(r.text)?.notes ?? [])
    .filter((n) => words(`${n.name} ${n.snippet ?? ''}`).some((w) => qs.has(w)))
    .map((n) => n.id).slice(0, MAX_READS);
  for (const id of ids) if (await readOne(be, id, answered)) return;
  await searchThenGet(be, q, answered);
}

export const strategies = { searchThenGet, coreFirst, listThenGet };
