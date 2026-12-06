#!/usr/bin/env node
// Retrieval harness: runs scripted strategies over a fixture layout and a question set and prints calls, bytes, empty
// searches and hit rate per question. Offline against a mock by default; --live URL runs against a local memrd.
//   node harness/retrieval/run.mjs [--layout before|after|both] [--strategy NAME|all] [--json] [--live http://127.0.0.1:8787/mcp [--settle SECONDS]]
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { counted } from './lib/metrics.mjs';
import { mockBackend } from './lib/backend-mock.mjs';
import { liveBackend } from './lib/backend-live.mjs';
import { strategies } from './lib/strategies.mjs';

const dir = fileURLToPath(new URL('.', import.meta.url));
const load = (f) => JSON.parse(readFileSync(`${dir}fixtures/${f}`, 'utf8'));

// `shared` is a backend already seeded for this layout (a live run seeds once per layout, not once per strategy).
export async function runOne(layout, strategyName, questions, live, settleMs, shared) {
  const be = shared ?? (live ? await liveBackend(live, layout, undefined, settleMs) : mockBackend(layout));
  try {
    const rows = [];
    for (const q of questions) {
      const c = counted(be);
      const answered = (t) => t.includes(q.answer);
      const lay = { coreId: layout.coreId ? be.notes[layout.coreId] ?? layout.coreId : undefined };
      await strategies[strategyName](c, q, answered, lay);
      const m = c.metrics;
      rows.push({ q: q.id, calls: m.calls, bytes: m.bytes, emptySearches: m.emptySearches, hit: m.seen.some(answered) });
    }
    const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
    return { layout: layout.layout, strategy: strategyName, rows,
      totals: { calls: sum('calls'), bytes: sum('bytes'), emptySearches: sum('emptySearches'), hits: rows.filter((r) => r.hit).length, questions: rows.length } };
  } finally { if (!shared) await be.cleanup(); }
}

export async function main(argv) {
  const arg = (n, d) => { const i = argv.indexOf(n); return i < 0 ? d : argv[i + 1]; };
  const layoutArg = arg('--layout', 'both'), stratArg = arg('--strategy', 'all'), live = arg('--live'), settleMs = Number(arg('--settle', 30)) * 1000;
  const questions = load('questions.json');
  const layouts = (layoutArg === 'both' ? ['before', 'after'] : [layoutArg]).map((l) => load(`${l}.json`));
  const names = stratArg === 'all' ? Object.keys(strategies) : [stratArg];
  const results = [];
  for (const l of layouts) {
    const be = live ? await liveBackend(live, l, undefined, settleMs) : mockBackend(l);
    try { for (const s of names) results.push(await runOne(l, s, questions, live, settleMs, be)); } finally { await be.cleanup(); }
  }
  if (argv.includes('--json')) { console.log(JSON.stringify(results, null, 2)); return results; }
  console.log(`${live ? `live ${live}` : 'mock'}  ${questions.length} questions`);
  console.log('layout  strategy        calls  bytes  empty  hits');
  for (const r of results) {
    const t = r.totals;
    console.log(`${r.layout.padEnd(7)} ${r.strategy.padEnd(15)} ${String(t.calls).padStart(5)} ${String(t.bytes).padStart(6)} ${String(t.emptySearches).padStart(6)}  ${t.hits}/${t.questions}`);
  }
  return results;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
