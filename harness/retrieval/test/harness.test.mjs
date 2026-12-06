import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { counted, isEmptySearch } from '../lib/metrics.mjs';
import { mockBackend } from '../lib/backend-mock.mjs';
import { assertLoopback, liveBackend } from '../lib/backend-live.mjs';
import { runOne } from '../run.mjs';

const load = (f) => JSON.parse(readFileSync(new URL(`../fixtures/${f}`, import.meta.url), 'utf8'));
const questions = load('questions.json');

test('an empty search is counted, an error answer is not', async () => {
  const c = counted(mockBackend(load('before.json')));
  await c.call('search', { query: 'zzzzqq' });
  await c.call('get', { id: 'note:nope' });
  assert.equal(c.metrics.emptySearches, 1);
  assert.equal(c.metrics.calls, 2);
  assert.equal(isEmptySearch({ text: 'not found', isError: true }), false);
});

test('every strategy finds every answer in both layouts (mock)', async () => {
  for (const l of ['before', 'after']) for (const s of ['searchThenGet', 'coreFirst', 'listThenGet']) {
    const r = await runOne(load(`${l}.json`), s, questions);
    assert.equal(r.totals.hits, questions.length, `${l}/${s}`);
  }
});

test('the after layout with coreFirst is cheaper than the before layout', async () => {
  const b = await runOne(load('before.json'), 'searchThenGet', questions);
  const a = await runOne(load('after.json'), 'coreFirst', questions);
  assert.ok(a.totals.calls < b.totals.calls);
  assert.ok(a.totals.bytes < b.totals.bytes);
});

test('--live refuses anything but loopback http', () => {
  assertLoopback('http://127.0.0.1:8787/mcp');
  assertLoopback('http://localhost:8787/mcp');
  for (const u of ['http://example.com/mcp', 'https://127.0.0.1/mcp', 'http://192.168.1.5:8787/mcp']) assert.throws(() => assertLoopback(u), /on this machine/);
});

test('live backend seeds, maps ids and deletes what it added', async () => {
  const calls = [];
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => (body += d)); req.on('end', () => {
      const { id, params } = JSON.parse(body); calls.push(params);
      const text = params.name === 'add' ? JSON.stringify({ id: `note:${params.arguments.name.toLowerCase().replace(/\W+/g, '-')}`, change: 1 })
        : params.name === 'update' ? '{}' : JSON.stringify({ detail: 'x' });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const fx = load('after.json');
    const be = await liveBackend(`http://127.0.0.1:${srv.address().port}/mcp`, fx, 'tg');
    await be.call('get', { id: 'note:core-facts' });
    assert.equal(calls.filter((c) => c.name === 'add').length, fx.notes.length);
    assert.equal(calls.find((c) => c.name === 'get').arguments.id, be.notes['note:core-facts']);
    await be.cleanup();
    assert.equal(calls.filter((c) => c.name === 'update' && c.arguments.delete).length, fx.notes.length);
  } finally { srv.close(); }
});
