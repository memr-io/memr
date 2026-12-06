// In-process stand-in for memrd with the same answer shapes the real tools give (checked against a live memrd):
//   search {query}  -> {"results":[{id,kind,name,score,match}]}   (keyword match over name and detail, ids only)
//   search {kind}   -> {"notes":[{id,kind,name,snippet}]}
//   search {}       -> overview {"counts":{...}}
//   get {id}        -> the entry with its full "detail"; an unknown id is an error answer.
const words = (s) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

export function mockBackend(fixture) {
  const notes = fixture.notes.map((n) => ({ ...n }));
  const ok = (v) => ({ text: JSON.stringify(v), isError: false });
  return {
    notes: Object.fromEntries(notes.map((n) => [n.id, n.id])),
    async call(tool, args = {}) {
      if (tool === 'get') {
        const n = notes.find((x) => x.id === args.id);
        return n ? ok({ id: n.id, kind: n.kind, name: n.name, detail: n.detail, children: [], backlinks: [] })
                 : { text: `not found: entry ${args.id}`, isError: true };
      }
      if (tool === 'search') {
        if (args.query) {
          const qs = words(args.query);
          const scored = notes.map((n) => {
            const name = words(n.name), body = words(n.detail);
            const s = qs.reduce((a, w) => a + (name.includes(w) ? 2 : 0) + (body.includes(w) ? 1 : 0), 0);
            return { n, s };
          }).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
          return ok({ results: scored.map((x) => ({ id: x.n.id, kind: x.n.kind, name: x.n.name, score: x.s, match: 'keyword' })) });
        }
        if (args.kind) {
          const list = notes.filter((n) => n.kind === args.kind).slice(0, args.limit ?? 20);
          return ok({ notes: list.map((n) => ({ id: n.id, kind: n.kind, name: n.name, snippet: n.detail.split('\n')[0].slice(0, 80) })) });
        }
        return ok({ counts: { notes: { note: notes.length } } });
      }
      return { text: `unknown tool ${tool}`, isError: true };
    },
    async cleanup() {},
  };
}
