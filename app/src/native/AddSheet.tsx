// The sheet that adds something small: a to-do (with who and when), a note of some kind, or a task of an event. The keyboard is up as it
// opens; Return or Add saves it. It stays, with what was typed, when saving fails. A note asks for what its type needs, as the
// browser's form does (core/new-note.ts).
//   ?kinds= what may be added, the first one picked   ?parent=, ?into= the entry it goes inside, and its name
//   ?kinds=journal the same form for a journal entry, with ?start= its day and ?text= what was typed in the journal's box
//   ?event= the event a task belongs to, with ?start= and ?end= when it lasts days and the task needs one of them
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useRef, useState, type ComponentRef, type ReactNode } from "react";
import { Keyboard, Platform, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { addDays } from "../core/feed";
import { entryPath } from "../core/markdown";
import { dueWords, niceDates } from "../core/nice-dates";
import { EMPTY_NOTE, insideOptions, newJournal, newNote, noteForm, type NewNoteFields } from "../core/new-note";
import { errorText, useNotes } from "../core/notes";
import { PEOPLE_KINDS, canAddKind } from "../core/people";
import { api, cap } from "../core/shared";
import { today } from "../core/today";
import { useAssignees, useSubkinds, useTags } from "../core/used-words";
import { Btn, Chip } from "../ui/bits";
import { DayPicker } from "../ui/DayPicker";
import { DateField, GrowInput, Input } from "../ui/form";
import { haptic } from "../ui/haptics";
import { useSay } from "../ui/status";
import { PickOne, SuggestInput } from "../ui/Suggest";
import { useLeave } from "../ui/nav-trail";
import { size, useTheme } from "../ui/theme";
import { journalBox } from "../ui/timeline-view";
import { Sheet } from "./Sheet";

/** A field's name and its example in one line: the sheet has no room for labels over the fields. */
const hint = (x: { label: string; placeholder: string }) => `${x.label}: ${x.placeholder[0].toLowerCase()}${x.placeholder.slice(1)}`;
const kindName = (k: string) => (k === "todo" ? "To-do" : cap(k));

export default function AddSheet() {
  const p = useLocalSearchParams<{ kinds?: string; parent?: string; into?: string; event?: string; start?: string; end?: string; first?: string; text?: string }>();
  const t = useTheme();
  const router = useRouter();
  const leave = useLeave();
  const say = useSay();
  const qc = useQueryClient();
  const now = today();
  // the kinds asked for; "notes" is every kind of note there is room for, then people, places and orgs
  const onlyJournal = p.kinds === "journal";
  const anyNote = p.kinds === "notes" || onlyJournal;
  const outline = useNotes({ place: "pages", pageId: null, todoView: "open", todoWho: "", treeShowDone: false });
  const limits = useQuery({ queryKey: ["limits"], enabled: anyNote, queryFn: () => api.limits().catch(() => null), staleTime: 60_000 });
  const kinds = !anyNote || onlyJournal ? (p.kinds ?? "todo").split(",") : [...(outline.data?.addKinds ?? []), ...PEOPLE_KINDS.map((x) => x.kind).filter((k) => canAddKind(limits.data, k)), ...(canAddKind(limits.data, "event") ? ["journal"] : [])];
  const [picked, setPicked] = useState(p.first ?? "");
  const kind = kinds.includes(picked) ? picked : kinds[0] ?? "note";
  const todo = kind === "todo";
  const journal = kind === "journal";
  // who has to-dos already: the likely answers to "who does it"
  const lists = useNotes({ place: "todos", pageId: null, todoView: "open", todoWho: "", treeShowDone: false });
  const whos = lists.data?.whos ?? [];
  const everyone = useAssignees();
  const [name, setName] = useState(p.text ?? "");
  // what a note's type asks for besides its name; kept while the type changes, so picking the wrong one first loses nothing
  const [f, setF] = useState<NewNoteFields>({ ...EMPTY_NOTE, day: (onlyJournal && p.start) || now });
  const set = (k: keyof NewNoteFields) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const form = noteForm(kind);
  const subkinds = useSubkinds(kind);
  const tags = useTags(kind);
  const pages = outline.data?.body.type === "pages" ? insideOptions(outline.data.body.nodes) : [];
  // what is left for the fields between the sheet's title and its button with the keyboard up; more than that scrolls
  const win = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const room = Math.max(170, win.height * 0.58 - insets.top - 200);
  // a field that offers words goes to the top as it opens, or its list would be below the part that shows
  const fields = useRef<ComponentRef<typeof ScrollView>>(null);
  const tops = useRef<Record<string, number>>({});
  const toTop = (id: string) => () => setTimeout(() => fields.current?.scrollTo({ y: tops.current[id] ?? 0 }), 50);
  const offering = (id: string, child: ReactNode) => <View onLayout={(e) => { tops.current[id] = e.nativeEvent.layout.y; }}>{child}</View>;
  const [who, setWho] = useState("");
  const [due, setDue] = useState("");
  const [open, setOpen] = useState<"" | "day" | "who">("");
  const ranged = !!p.event && !!p.end && p.end !== p.start;
  const days: string[] = ranged ? [p.start!, p.end!].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)) : p.event ? [] : [now, addDays(now, 1), addDays(now, 7)];
  const save = useMutation({
    mutationFn: async () => {
      if (ranged && !due) throw new Error("Pick the day it is due: the event lasts more than one.");
      if (journal) return (await api.addJournal(...newJournal({ ...f, name }))).id;
      const meta = todo ? { status: "open", ...(due ? { due } : {}), ...(who.trim() ? { assignee: who.trim().toLowerCase() } : {}) } : undefined;
      const made = await api.addEntity(anyNote ? newNote(kind, { ...f, name }) : { kind, name: name.trim(), ...(p.parent ? { parent_id: p.parent } : {}), ...(meta ? { meta } : {}) });
      if (p.event) await api.editEntity(made.id, { project: p.event } as never);
      return made.id;
    },
    onSuccess: (id) => {
      haptic.good();
      say(journal ? "Added to your journal" : p.event ? "Task added" : "Added");
      if (onlyJournal) journalBox.saved?.();
      // a new note is opened to write in; a to-do joins the list one was looking at
      const page = anyNote && !onlyJournal ? entryPath(journal ? "event" : kind, id) : null;
      if (page && Platform.OS === "web") return router.replace(page as never); // a browser goes back a moment later, and would take the note with it
      leave();
      if (page) router.push(page as never);
    },
    onError: () => haptic.bad(),
    onSettled: () => qc.invalidateQueries(),
  });
  const submit = () => { if (name.trim() && !save.isPending) save.mutate(); };
  const strip = (children: React.ReactNode) => (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" style={{ marginHorizontal: -20, flexGrow: 0 }} contentContainerStyle={{ gap: 8, paddingHorizontal: 20 }}>{children}</ScrollView>
  );
  const nameField = journal ? <GrowInput label={form.name!.label} autoFocus value={name} onChangeText={setName} onSubmit={submit} placeholder={form.name!.label} style={{ fontSize: 18 }} /> : <Input label="Name" autoFocus value={name} onChangeText={setName} onSubmitEditing={submit} returnKeyType="done" submitBehavior="submit" placeholder={todo ? "What needs doing?" : "Name"} style={{ fontSize: 18 }} />;
  const title = p.event ? "New task" : onlyJournal ? "New journal entry" : anyNote ? "New note" : kinds.length > 1 ? "Add inside" : p.parent ? "New step" : "New to-do";
  return (
    <Sheet title={title}>
      {p.into ? <Text numberOfLines={1} style={{ color: t.muted, fontSize: size.small, marginTop: -10 }}>in {p.into}</Text> : null}
      {kinds.length > 1 ? strip(kinds.map((k) => <Chip key={k} text={anyNote ? noteForm(k).title : kindName(k)} on={k === kind} onPress={() => { haptic.tick(); setPicked(k); }} />)) : null}
      {anyNote ? (
        <ScrollView ref={fields} style={{ maxHeight: room, flexGrow: 0, marginHorizontal: -20 }} contentContainerStyle={{ gap: 12, paddingHorizontal: 20 }} keyboardShouldPersistTaps="handled">
          {nameField}
          {form.day ? <DateField label="Day" value={f.day} onChange={set("day")} /> : null}
          {form.subkind ? offering("subkind", <SuggestInput label={form.subkind.label} placeholder={hint(form.subkind)} value={f.subkind} onChange={set("subkind")} words={subkinds} onOpen={toTop("subkind")} onSubmit={submit} returnKeyType="done" />) : null}
          {form.tags ? offering("tags", <SuggestInput label={form.tags.label} many placeholder={hint(form.tags)} value={f.tags} onChange={set("tags")} words={tags.words} onOpen={() => { tags.onOpen(); toTop("tags")(); }} onSubmit={submit} returnKeyType="done" autoCapitalize="none" />) : null}
          {form.inside && pages.length ? offering("inside", <PickOne label="Inside" value={f.inside} none="Nothing (top level)" placeholder="Inside: nothing (top level)" options={pages.map(([id, name]) => ({ id, name }))} onChange={set("inside")} onOpen={toTop("inside")} />) : null}
          <Input label={form.detail.label} placeholder={form.detail.placeholder} value={f.detail} onChangeText={set("detail")} multiline style={{ minHeight: 84, textAlignVertical: "top" }} />
        </ScrollView>
      ) : nameField}
      {todo ? strip(<>
        {days.map((d) => <Chip key={d} text={ranged ? niceDates({ start: d }) : d === addDays(now, 7) ? "Next week" : dueWords(d, now)} on={due === d} onPress={() => { haptic.tick(); setDue(due === d ? "" : d); setOpen(""); }} />)}
        <Chip text={due && !days.includes(due) ? dueWords(due, now) : "Pick a day"} on={open === "day" || (!!due && !days.includes(due))} onPress={() => { Keyboard.dismiss(); setOpen(open === "day" ? "" : "day"); }} />
      </>) : null}
      {todo && open === "day" ? <DayPicker value={due || p.start || ""} onPick={(d) => { setDue(d); setOpen(""); }} /> : null}
      {todo && !p.event ? strip(<>
        {whos.map((w) => <Chip key={w} text={cap(w)} on={who.toLowerCase() === w} onPress={() => { haptic.tick(); setWho(who.toLowerCase() === w ? "" : w); setOpen(""); }} />)}
        <Chip text="Someone else" on={open === "who" || (!!who && !whos.includes(who.toLowerCase()))} onPress={() => setOpen(open === "who" ? "" : "who")} />
      </>) : null}
      {todo && open === "who" ? <SuggestInput label="Who does it" autoFocus autoCapitalize="none" value={who} onChange={setWho} words={everyone.words} onOpen={everyone.onOpen} onSubmit={submit} placeholder="A name, or an assistant such as claude" /> : null}
      {save.error ? <Text role="alert" style={{ color: t.danger, fontSize: 15 }}>{errorText(save.error)}</Text> : null}
      <View><Btn text={save.isPending ? "Adding…" : "Add"} tone="primary" disabled={!name.trim() || save.isPending || !kinds.length} onPress={submit} /></View>
    </Sheet>
  );
}
