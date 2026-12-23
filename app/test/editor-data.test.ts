import { test } from "node:test";
import assert from "node:assert/strict";
import { entityChanges, eventChanges, eventDraft, eventProblems, linkFor, offerLink, suggest, withOffers } from "../src/lib/editor-data.ts";
import { formatDigits } from "../src/lib/dates.ts";
import { pickerDay } from "../src/ui/pick-day.ts";

const ents = [
  { id: "place:durham", kind: "place", name: "Durham" }, { id: "person:dana", kind: "person", name: "Dana Smith" },
  { id: "org:duke", kind: "org", name: "Duke University" }, { id: "place:raleigh-durham", kind: "place", name: "Raleigh-Durham" },
] as never[];
const fields = { title: " Trip ", lane: "travel", importance: 5, summary: "", detail: "x  \n", confidence: "confirmed", visibility: "private", sensitive: false, source: "" };

test("the link picker ranks exact, prefix, word prefix, then the rest, and ends with Create new", () => {
  const s = suggest(ents, "dur", []);
  assert.deepEqual(s.map((x) => ("ent" in x ? (x.ent as { name: string }).name : `+${x.create}`)), ["Durham", "Raleigh-Durham", "Duke University", "+dur"]);
  assert.deepEqual(suggest(ents, "  ", []), []);
  assert.equal(suggest(ents, "dur", [{ entity_id: "place:durham", role: "place", name: "Durham" }]).length, 3, "already linked ones drop out");
});

test("the deployment's suggestions come after the person's own matches: theirs link, the rest offer to add", () => {
  const label = (x: ReturnType<typeof withOffers>[number]) => ("ent" in x ? (x.ent as { id: string }).id : "offer" in x ? `~${x.offer.label}` : `+${x.create}`);
  const got = [
    { label: "Durham", value: "Durham, North Carolina", entry: "place:durham" }, // already listed by the person's own match
    { label: "Home", value: "Durham, North Carolina", entry: "place:home" }, // theirs, under another name
    { label: "durham", value: "Durham, England", act: "find" }, // a place of theirs by that name
    { label: "Durham, North Carolina", value: "Durham, North Carolina", act: "find" },
    { label: "Durango, Colorado", value: "Durango, Colorado", act: "find" },
  ];
  const s = withOffers(suggest(ents, "dur", []), got, ents, [{ entity_id: null, role: "place", name: "Durango, Colorado" }], "place");
  assert.deepEqual(s.map(label), ["place:durham", "place:raleigh-durham", "org:duke", "place:home", "~Durham, North Carolina", "+dur"]);
  assert.deepEqual(withOffers(suggest(ents, "dur", []), [], ents, [], "place").map(label), suggest(ents, "dur", []).map(label), "none: as before");
  assert.deepEqual(offerLink(got[3], "place"), { entity_id: null, role: "place", name: "Durham, North Carolina", act: { action: "find", value: "Durham, North Carolina" } });
  assert.deepEqual(offerLink({ label: "Dur", value: "x" }, "org"), { entity_id: null, role: "org", name: "Dur" }, "no action: a plain new entry");
});

test("Add links an exact name, or makes a new one of the chosen kind", () => {
  assert.equal(linkFor(ents, "durham", "person").entity_id, "place:durham");
  assert.deepEqual(linkFor(ents, "Chapel Hill", "place"), { entity_id: null, role: "place", name: "Chapel Hill" });
});

test("an event draft trims, drops trailing space from the detail, and still going clears the last end", () => {
  const { draft, rows } = eventDraft(fields, [{ start: "2019", end: "2020" }], true, null);
  assert.equal(draft.title, "Trip");
  assert.equal(draft.detail, "x");
  assert.equal(draft.end, null);
  assert.equal(rows[0].end, "");
  assert.ok(!("spans" in draft));
});

test("checks: a title, dates in form, an end needs a start, spans join up", () => {
  const p = (spans: { start: string; end: string }[], ongoing = false, title = "T") => {
    const { draft, rows } = eventDraft({ ...fields, title }, spans, ongoing, null);
    return eventProblems(draft, rows, ongoing);
  };
  assert.deepEqual(p([{ start: "", end: "" }], false, ""), ["A title is needed."]);
  assert.deepEqual(p([{ start: "19", end: "" }]), ["Start should be YYYY, YYYY-MM or YYYY-MM-DD."]);
  assert.deepEqual(p([{ start: "", end: "2001" }]), ["An end date needs a start date (a year is enough)."]);
  assert.deepEqual(p([{ start: "2001", end: "" }, { start: "2010", end: "" }], true), ["Span 1 needs an end date (only the last can be still going)."]);
  assert.deepEqual(p([{ start: "2001", end: "2004" }, { start: "2010", end: "" }], true), []);
});

test("an edit sends only what changed; a kept source is not sent", () => {
  const before = { title: "Trip", lane: "travel", summary: "", detail: "", source: "from-kyle", links: [{ entity_id: "place:durham", role: "place" }], start: "2019", end: null, ongoing: false, spans: null } as never;
  assert.deepEqual(eventChanges(before, { title: "Trip", lane: "home", source: "from-kyle", links: [{ entity_id: "place:durham", role: "place" }], start: "2019", end: null, ongoing: false }), { lane: "home" });
  const en = { name: "A", source: "s", meta: { status: "open" }, blocked_by: ["b", "a"], project: { id: "p" } } as never;
  assert.deepEqual(entityChanges(en, { name: "A", source: "s", meta: { status: "open" }, blocked_by: ["a", "b"], project: "p" }), {});
  assert.deepEqual(entityChanges(en, { name: "B", meta: { status: "done" }, project: null }), { name: "B", meta: { status: "done" }, project: null });
});

test("dates take digits and the day picker opens on the nearest day", () => {
  assert.equal(formatDigits("20070615"), "2007-06-15");
  assert.equal(formatDigits("2007-0"), "2007-0");
  assert.equal(pickerDay("2007"), "2007-01-01");
  assert.equal(pickerDay("2007-06"), "2007-06-01");
  assert.equal(pickerDay("20"), "");
});

test("pickTodos: nothing until typed, best match first, chosen ones and the to-do itself left out, at most eight", async () => {
  const { pickTodos } = await import("../src/lib/editor-data.ts");
  const all = [{ id: "a", name: "Paint the hall" }, { id: "b", name: "Buy paint" }, { id: "c", name: "Hang drywall" }, { id: "d", name: "Paint" }];
  assert.deepEqual(pickTodos(all, "", [], "x"), []);
  assert.deepEqual(pickTodos(all, "  ", [], "x"), []);
  assert.deepEqual(pickTodos(all, "paint", [], "x").map((o) => o.id), ["d", "a", "b"]);
  assert.deepEqual(pickTodos(all, "PAINT", ["a"], "d").map((o) => o.id), ["b"]);
  const many = Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, name: `Task ${i}` }));
  assert.equal(pickTodos(many, "task", [], "x").length, 8);
});
