import { test } from "node:test";
import assert from "node:assert/strict";
import { deleteEntry, describeTies, mergeEntry, retarget, tiesOf } from "../src/lib/merge.ts";

/** A fake client that records every write. */
function fake() {
  const writes: [string, string, unknown][] = [];
  const events: Record<string, { links: { entity_id: string; role: string }[]; detail?: string; summary?: string }> = {
    "ev:show": { links: [{ entity_id: "place:old", role: "place" }, { entity_id: "person:dana", role: "person" }] },
    "ev:both": { links: [{ entity_id: "place:old", role: "place" }, { entity_id: "place:new", role: "place" }] },
    "ev:story": { links: [], detail: "Saw a band at [[Sherman Theater|the Sherman]] and [[place:old#history]].", summary: "" },
  };
  const api = {
    tree: async () => ({ ancestors: [{ id: "project:music", kind: "project", name: "Music" }], children: [{ id: "note:seats", kind: "note", name: "Seats" }] }),
    event: async (id: string) => events[id],
    entity: async () => ({ detail: "Went to [[sherman theater]] twice." }),
    editEvent: async (id: string, c: unknown) => { writes.push(["event", id, c]); return {}; },
    editEntity: async (id: string, c: unknown) => { writes.push(["entity", id, c]); return {}; },
    removeEntity: async (id: string) => { writes.push(["remove", id, null]); return { id }; },
  };
  return { api: api as never, writes };
}

const old = {
  id: "place:old", kind: "place", name: "Sherman Theater",
  events: [{ id: "ev:show" }, { id: "ev:both" }],
  backlinks: [{ id: "ev:story", kind: "event", title: "Story" }, { id: "note:diary", kind: "note", title: "Diary" }],
} as never;

test("retarget points [[links]] by title or id at the new name, any case, keeping #section and |label", () => {
  assert.equal(retarget("[[Sherman Theater]], [[sherman theater|it]], [[place:old#x]], [[Sherman Theaters]]", ["Sherman Theater", "place:old"], "Sherman Theater (Stroudsburg)"),
    "[[Sherman Theater (Stroudsburg)]], [[Sherman Theater (Stroudsburg)|it]], [[Sherman Theater (Stroudsburg)#x]], [[Sherman Theaters]]");
});

test("the ties name the events, what is inside and the links, and the parent things move up to", async () => {
  const { api } = fake();
  const t = await tiesOf(api, old);
  assert.equal(describeTies(t), "2 events link to it; 1 entry sits inside it; “Story”, “Diary” name it in a [[link]].");
  assert.deepEqual(t.parent, { id: "project:music", name: "Music", kind: "project" });
  assert.equal(describeTies({ events: [], children: [], backlinks: [], parent: null }), "Nothing links to it.");
});

test("delete moves what is inside up to the parent, then deletes", async () => {
  const { api, writes } = fake();
  await deleteEntry(api, old, await tiesOf(api, old));
  assert.deepEqual(writes, [["entity", "note:seats", { project: "project:music" }], ["remove", "place:old", null]]);
});

test("merge relinks events (no duplicate link), moves children and [[links]], then deletes", async () => {
  const { api, writes } = fake();
  const line = await mergeEntry(api, old, { id: "place:new", name: "Sherman Theater (Stroudsburg)" }, await tiesOf(api, old));
  assert.deepEqual(writes, [
    ["event", "ev:show", { links: [{ entity_id: "place:new", role: "place" }, { entity_id: "person:dana", role: "person" }] }],
    ["event", "ev:both", { links: [{ entity_id: "place:new", role: "place" }] }],
    ["entity", "note:seats", { project: "place:new" }],
    ["event", "ev:story", { detail: "Saw a band at [[Sherman Theater (Stroudsburg)|the Sherman]] and [[Sherman Theater (Stroudsburg)#history]].", summary: "" }],
    ["entity", "note:diary", { detail: "Went to [[Sherman Theater (Stroudsburg)]] twice." }],
    ["remove", "place:old", null],
  ]);
  assert.equal(line, "Merged into Sherman Theater (Stroudsburg): moved 2 events, 1 entry, 2 links. Undo it from Recent changes.");
  await assert.rejects(mergeEntry(api, old, { id: "place:old", name: "x" }, await tiesOf(api, old)));
});
