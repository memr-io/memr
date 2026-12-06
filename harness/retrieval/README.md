# Retrieval harness

Measures what memory lookups cost, so notes can be restructured to be found faster. It runs scripted strategies over a
fixture layout and a question set, and prints calls, result bytes, empty searches and hit rate.

```
node --test harness/retrieval/test/*.test.mjs          # tests (no network)
node harness/retrieval/run.mjs                         # offline, mock backend, both layouts, all strategies
node harness/retrieval/run.mjs --layout after --strategy coreFirst --json
node harness/retrieval/run.mjs --live http://127.0.0.1:8787/mcp   # a local memrd
```

- `fixtures/before.json`, `after.json`: the same facts as a few big notes ("before") and as a small core note plus split,
  clearly titled notes ("after"). `questions.json`: each question has the search words a person would use and the answer text.
- `lib/strategies.mjs`: `searchThenGet`, `coreFirst` (read the core note first), `listThenGet` (list notes, read the ones
  whose name or snippet matches). A hit means the answer text appeared in something a call returned.
- `lib/backend-mock.mjs` answers in the same shapes as memrd: `search` with a query gives ids only (`{results:[...]}`), a
  `kind` listing gives `{notes:[...snippet]}`, `get` gives the full `detail`; an unknown id is an error answer.
- The mock matches words only. The real search also matches by meaning (`"match":"meaning"`), but only once memrd has embedded
  the entry, in a background queue up to about 20 seconds after the write. `--live` seeds once per layout and waits `--settle` seconds (default 30);
  `0` is right for a memrd started with `MEMR_EMBEDDINGS=off` (keyword only).
- `--live` needs a memrd with `MEMR_AUTH=none` on this machine and refuses any other address. It writes: it adds the fixture notes
  (names carry a random tag) and deletes them at the end. Use a throwaway database; results include any other notes in it.
