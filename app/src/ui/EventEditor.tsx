// Add or edit an event: title, lane, importance, its dates (one span or several), what it says, who and what it links to,
// and the rarer fields under "More options". The checks and "what changed" are lib/editor-data.ts.
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Platform, Image, Pressable, Text, View } from "react-native";
import { errorText } from "../core/notes";
import { useFormOpen } from "../core/live";
import { privateAllowed, useEntities, useLaneChoices } from "../core/editing";
import {
  ApiError, CONFIDENCE, caps, IMPORTANCE, KINDS, VISIBILITY, api, eventChanges, eventDraft, eventProblems, hasLink, linkFor, offerLink, spanRowsOf, suggest,
  withOffers, type DraftLink, type EventDetail, type EventInput, type SpanRow, type Suggestion,
} from "../core/shared";
import { Btn, Credits, Meta } from "./bits";
import { usePhone } from "./phone";
import { EditorChrome } from "./PhoneScreen";
import { confirm } from "./confirm";
import { CheckField, Choice, DateField, Field, Input, More, Problems, TitleInput } from "./form";
import { MdEditor } from "./MdEditor";
import { usePicturePicker, type Picked } from "./picture-picker";
import { useSay } from "./status";
import { useFieldSuggestions } from "./SuggestField";
import { readerLocale } from "./extra";
import { radius, size, useTheme } from "./theme";

export function EventEditor({ event, defaults = {} }: { event: EventDetail | null; defaults?: Partial<EventInput> }) {
  const router = useRouter();
  const qc = useQueryClient();
  const say = useSay();
  useFormOpen();
  const ents = useEntities();
  const e: Partial<EventDetail> = event ?? { lane: "life", importance: 5, confidence: "confirmed", visibility: "private", ...defaults } as Partial<EventDetail>;
  const lanes = useLaneChoices(e.lane);
  const [f, setF] = useState({
    title: e.title ?? "", lane: e.lane ?? "life", importance: e.importance ?? 5, summary: e.summary ?? "", detail: e.detail ?? "",
    confidence: e.confidence ?? "confirmed", visibility: e.visibility ?? "private", sensitive: Boolean(e.sensitive),
    private: Boolean((e as { private?: boolean }).private), source: e.source ?? "",
  });
  const set = <K extends keyof typeof f>(k: K) => (v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const [spans, setSpans] = useState<SpanRow[]>(spanRowsOf(e));
  const [ongoing, setOngoing] = useState(Boolean(e.ongoing));
  const [links, setLinks] = useState<DraftLink[]>((event?.links ?? []).map((l) => ({ entity_id: l.entity_id, role: l.role, name: l.name })));
  const [more, setMore] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<Picked | null>(null);
  const phone = usePhone();
  const now = JSON.stringify([f, spans, ongoing, links, picked?.uri ?? picked?.name]);
  const [first] = useState(now);
  // the phone app: where to go now that it is saved (EditorChrome goes, without asking about unsaved changes)
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const leave = (go: () => void) => setLeaving(() => go);
  const picker = usePicturePicker(setPicked);

  const setSpan = (i: number, k: keyof SpanRow) => (v: string) => setSpans((rows) => rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const back = (id: string | null) => {
    if (router.canGoBack()) router.back();
    else router.replace((id ? `/event/${encodeURIComponent(id)}` : "/timeline") as never);
  };

  async function save() {
    const { rows, draft } = eventDraft({ ...f, private: privateAllowed() ? f.private : undefined }, spans, ongoing, event);
    const local = eventProblems(draft, rows, ongoing);
    setProblems(local);
    if (local.length) return;
    setBusy(true);
    try {
      // A picture chosen for a new event is checked and shrunk first, so a bad file stops the save before anything is added.
      const picture = !event && picked ? await picked.file() : null;
      // New people, places and orgs first, so the links can point at them. One the deployment offered is filled in by its
      // action right after it is added; if that fails, the entry is still there to fix on its own page.
      const made: DraftLink[] = [];
      const unfilled: string[] = [];
      for (const l of links) {
        if (l.entity_id) { made.push(l); continue; }
        const { act, ...rest } = l;
        const added = (await api.addEntity({ kind: l.role, name: l.name })).id;
        made.push({ ...rest, entity_id: added });
        if (act) await api.entryExtraAct(added, act.action, act.value, readerLocale()).catch(() => unfilled.push(l.name));
      }
      setLinks(made);
      const finalLinks = made.map((l) => ({ entity_id: l.entity_id!, role: l.role as "place" | "person" | "org" }));
      let id: string;
      if (event) {
        const changes = eventChanges(event, { ...draft, links: finalLinks });
        if (!Object.keys(changes).length) { if (phone) return leave(() => back(event.id)); say("No changes"); return back(event.id); }
        await api.editEvent(event.id, changes);
        id = event.id;
        say(unfilled.length ? `Saved, but ${unfilled.join(", ")} could not be filled in: see its page` : "Saved");
      } else {
        const { source, ...rest } = draft;
        id = (await api.addEvent({ ...rest, ...(source ? { source } : {}), links: finalLinks,
          ...(defaults.parent_id ? { parent_id: defaults.parent_id } : {}) } as Partial<EventInput>)).id;
        let note = unfilled.length ? `Added, but ${unfilled.join(", ")} could not be filled in: see its page` : "Added";
        if (picture) {
          try { await api.setPicture(id, picture); }
          catch (err) { note = `Added, but the picture was not saved: ${err instanceof ApiError ? err.problems.join("; ") : errorText(err)}`; }
        }
        say(note);
      }
      const page = `/event/${encodeURIComponent(id)}` as never;
      if (phone) { void qc.invalidateQueries(); return leave(() => (event ? back(id) : router.replace(page))); }
      await qc.invalidateQueries();
      router.replace(page);
    } catch (err) {
      setProblems(err instanceof ApiError ? err.problems : [errorText(err)]);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!event || !(await confirm(`Remove “${event.title}” from the timeline? You can undo it from Recent changes.`, "Remove"))) return;
    try {
      await api.removeEvent(event.id);
      say("Removed. Undo it from Recent changes.");
      if (phone) { void qc.invalidateQueries({ predicate: (q) => !q.queryKey.includes(event.id) }); return leave(() => (Platform.OS === "web" ? router.replace("/timeline") : router.dismissTo("/timeline"))); }
      await qc.invalidateQueries();
      router.replace("/timeline");
    } catch (err) {
      setProblems(err instanceof ApiError ? err.problems : [errorText(err)]);
    }
  }

  return (
    <View role="form" aria-label={event ? "Edit event" : "New event"} style={{ gap: phone ? 18 : 12 }}>
      {/* the phone's Save is in the header, so what stopped it is said right under it */}
      {phone ? <Problems list={problems} /> : null}
      {event || phone ? null : <Meta>Added straight to the timeline, with you as the source.{defaults.parent_id ? " It goes inside the event you came from." : ""}</Meta>}
      <Field label="Title"><TitleInput label="Title" value={f.title} onChangeText={set("title")} /></Field>
      <View style={{ flexDirection: "row", gap: 12, flexWrap: "wrap" }}>
        <Field label="Lane"><Choice label="Lane" value={f.lane} options={lanes} onChange={set("lane")} /></Field>
        <Field label="Importance"><Choice label="Importance" value={f.importance} options={IMPORTANCE} onChange={set("importance")} /></Field>
      </View>
      {spans.map((r, i) => (
        <View key={i} style={phone ? { gap: 14 } : { flexDirection: "row", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <Field label={spans.length > 1 ? `Span ${i + 1} start` : "Start"}><DateField label={spans.length > 1 ? `Span ${i + 1} start` : "Start"} value={r.start} onChange={setSpan(i, "start")} /></Field>
          <Field label={spans.length > 1 ? `Span ${i + 1} end` : "End"}>
            <DateField label={spans.length > 1 ? `Span ${i + 1} end` : "End"} value={r.end} onChange={setSpan(i, "end")} disabled={ongoing && i === spans.length - 1} />
          </Field>
          {spans.length > 1 ? <Btn text="Remove" onPress={() => setSpans((rows) => rows.filter((_, j) => j !== i))} /> : null}
        </View>
      ))}
      <Meta>Digits only: 2007, 200706 or 20070615, as precise as you know. Leave End empty for a single moment.</Meta>
      <View style={{ flexDirection: "row", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        {/* A new span comes after the last one, so the one before it needs an end: not "still going" any more. */}
        <Btn text="Add another span" onPress={() => { setOngoing(false); setSpans((rows) => [...rows, { start: "", end: "" }]); }} />
        <CheckField label="Still going" value={ongoing} onChange={(on) => { setOngoing(on); if (on) setSpan(spans.length - 1, "end")(""); }} />
      </View>
      <Field label="Summary"><Input label="Summary" value={f.summary} onChangeText={set("summary")} multiline style={{ minHeight: 48 }} /></Field>
      <Field label="Detail"><MdEditor label="Detail" value={f.detail} onChange={set("detail")} /></Field>
      {!event && caps().pictures ? (
        <Field label={phone ? "Photo" : "Picture"} hint={phone ? "optional" : "optional; one picture, shrunk if it is big"}>
          <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
            <Btn text={picked ? "Choose another" : phone ? "Add a photo" : "Choose a picture"} onPress={picker.open} />
            {picked ? <>{picked.uri ? <Image source={{ uri: picked.uri }} accessibilityLabel="The chosen photo" style={{ width: 56, height: 56, borderRadius: radius }} /> : <Meta>{picked.name}</Meta>}<Btn text="Clear" onPress={() => setPicked(null)} /></> : null}
            {picker.element}
          </View>
        </Field>
      ) : null}
      <LinkPicker links={links} setLinks={setLinks} all={ents.data ?? []} loadError={ents.error ? errorText(ents.error) : null} />
      <More title="More options" hint={`confidence, visibility, source${event ? ", remove" : ""}`} open={more} onToggle={() => setMore((x) => !x)}>
        <View style={{ flexDirection: "row", gap: 12, flexWrap: "wrap" }}>
          <Field label="Confidence"><Choice label="Confidence" value={f.confidence} options={CONFIDENCE as [EventDetail["confidence"], string][]} onChange={set("confidence")} /></Field>
          <Field label="Visibility"><Choice label="Visibility" value={f.visibility} options={VISIBILITY as [EventDetail["visibility"], string][]} onChange={set("visibility")} /></Field>
        </View>
        <CheckField label="Sensitive" value={f.sensitive} onChange={set("sensitive")} />
        {privateAllowed() ? <CheckField label="Private" hint="only you can see it, even in a shared space" value={f.private} onChange={set("private")} /> : null}
        <Field label="Source"><Input label="Source" value={f.source} onChangeText={set("source")} placeholder={event ? "" : "from you, if left empty"} /></Field>
        {event ? <Meta>Leave it as it is and you're added to the sources.</Meta> : null}
        {event ? <View style={{ alignSelf: "flex-start" }}><Btn text="Remove this event…" tone="danger" onPress={() => void remove()} /></View> : null}
      </More>
      {phone ? <EditorChrome title={event ? "Edit event" : defaults.parent_id ? "New event inside" : "New event"} save={event ? "Save" : "Add"} busy={busy} dirty={now !== first} leaving={leaving} onSave={() => void save()} onCancel={() => back(event?.id ?? null)} /> : (
        <>
          <Problems list={problems} />
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Btn text={event ? "Save" : "Add to timeline"} tone="primary" disabled={busy} onPress={() => void save()} />
            <Btn text="Cancel" onPress={() => back(event?.id ?? null)} />
          </View>
        </>
      )}
    </View>
  );
}

/** Linked people, places and orgs, and a search box to add more: pick a match, or "Create new" adds one that isn't there yet.
 * The deployment may suggest more for the kind of new entry (the field named after it: "place", "person", "org"), after
 * the person's own matches: one of their entries, or something to add, filled in by the deployment once it is added. */
function LinkPicker({ links, setLinks, all, loadError }: { links: DraftLink[]; setLinks: (f: (l: DraftLink[]) => DraftLink[]) => void; all: import("../core/shared").EntitySummary[]; loadError: string | null }) {
  const t = useTheme();
  const [kind, setKind] = useState("place");
  const [typed, setTyped] = useState("");
  const [active, setActive] = useState(0);
  const got = useFieldSuggestions(kind, typed, readerLocale());
  const shown = withOffers(suggest(all, typed, links), got.suggestions, all, links, kind);
  const offered = shown.some((x) => "offer" in x);
  const push = (l: DraftLink) => { setLinks((ls) => (hasLink(ls, l) ? ls : [...ls, l])); setTyped(""); setActive(0); };
  const choose = (x: Suggestion) => push("ent" in x ? { entity_id: x.ent.id, role: x.ent.kind, name: x.ent.name }
    : "offer" in x ? offerLink(x.offer, kind) : { entity_id: null, role: kind, name: x.create });
  const add = () => { if (typed.trim()) push(linkFor(all, typed.trim(), kind)); };
  const key = (e: { nativeEvent: { key: string }; preventDefault?: () => void }) => {
    const k = e.nativeEvent.key;
    if (!shown.length) return;
    if (k === "ArrowDown" || k === "ArrowUp") { e.preventDefault?.(); setActive((a) => (a + (k === "ArrowDown" ? 1 : shown.length - 1)) % shown.length); }
    else if (k === "Escape") setTyped("");
  };
  return (
    <View style={{ gap: 6 }}>
      <Text role="heading" aria-level={3} style={{ color: t.ink2, fontSize: size.small, fontWeight: "600" }}>People, places, orgs</Text>
      <View role="list" aria-label="Linked" style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {links.length ? links.map((l, i) => (
          <View role="listitem" key={`${l.role}:${l.entity_id ?? l.name}`} style={{ flexDirection: "row", gap: 6, alignItems: "center", borderWidth: 1, borderColor: t.grid, borderRadius: radius, paddingHorizontal: 8, paddingVertical: 2 }}>
            <Text style={{ color: t.muted, fontSize: size.small }}>{l.role}</Text>
            <Text style={{ color: t.ink }}>{l.name}</Text>
            {l.entity_id ? null : <Text style={{ color: t.accent, fontSize: size.small }}>new</Text>}
            <Pressable role="button" aria-label={`Remove ${l.name}`} onPress={() => setLinks((ls) => ls.filter((_, j) => j !== i))} hitSlop={6}><Text style={{ color: t.muted }}>×</Text></Pressable>
          </View>
        )) : <Meta>None yet.</Meta>}
      </View>
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <Choice label="Kind of new entry" value={kind} options={KINDS} onChange={setKind} />
        <Input label="Search people, places, orgs" placeholder="Search people, places, orgs" value={typed} onChangeText={(v) => { setTyped(v); setActive(0); }}
          onKeyPress={key as never} onSubmitEditing={() => (shown.length ? choose(shown[Math.min(active, shown.length - 1)]) : add())} style={{ flex: 1, minWidth: 180 }}
          role="combobox" aria-expanded={shown.length > 0} />
        <Btn text="Add" onPress={add} />
      </View>
      {shown.length ? (
        <View role="menu" aria-label="Matches" style={{ borderWidth: 1, borderColor: t.grid, borderRadius: radius }}>
          {shown.map((x, i) => (
            <Pressable key={"ent" in x ? x.ent.id : "offer" in x ? `offer:${x.offer.label}` : "create"} role="menuitem" aria-selected={i === active} onPress={() => choose(x)}
              style={{ paddingHorizontal: 10, paddingVertical: 6, backgroundColor: i === active ? t.surface : "transparent" }}>
              {"ent" in x
                ? <Text style={{ color: t.ink }}><Text style={{ color: t.muted, fontSize: size.small }}>{x.ent.kind}  </Text>{x.ent.name}{x.ent.subkind ? <Text style={{ color: t.muted, fontSize: size.small }}>  {x.ent.subkind}</Text> : null}</Text>
                : "offer" in x
                  ? <Text style={{ color: t.ink }}><Text style={{ color: t.muted, fontSize: size.small }}>{kind}  </Text>{x.offer.label}<Text style={{ color: t.accent, fontSize: size.small }}>  add</Text></Text>
                  : <Text style={{ color: t.accent }}>Create new {kind} “{x.create}”</Text>}
            </Pressable>
          ))}
        </View>
      ) : null}
      {offered ? <Credits credit={got.credit ?? []} /> : null}
      {loadError ? <Meta>Couldn't load people and places: {loadError}</Meta> : <Meta>Pick from the list so it links to the right one. "Create new" adds one that isn't there yet.</Meta>}
    </View>
  );
}
