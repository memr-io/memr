// The sheet that adds something small: a to-do (with who and when), a note of some kind, or a task of an event. The keyboard is up as it
// opens; Return or Add saves it. It stays, with what was typed, when saving fails.
//   ?kinds= what may be added, the first one picked   ?parent=, ?into= the entry it goes inside, and its name
//   ?event= the event a task belongs to, with ?start= and ?end= when it lasts days and the task needs one of them
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Keyboard, ScrollView, Text, View } from "react-native";
import { addDays } from "../core/feed";
import { entryPath } from "../core/markdown";
import { dueWords, niceDates } from "../core/nice-dates";
import { errorText, useNotes } from "../core/notes";
import { PEOPLE_KINDS, canAddKind } from "../core/people";
import { api, cap } from "../core/shared";
import { today } from "../core/today";
import { useAssignees } from "../core/used-words";
import { Btn, Chip } from "../ui/bits";
import { DayPicker } from "../ui/DayPicker";
import { Input } from "../ui/form";
import { haptic } from "../ui/haptics";
import { useSay } from "../ui/status";
import { SuggestInput } from "../ui/Suggest";
import { size, useTheme } from "../ui/theme";
import { Sheet } from "./Sheet";

const kindName = (k: string) => (k === "todo" ? "To-do" : cap(k));

export default function AddSheet() {
  const p = useLocalSearchParams<{ kinds?: string; parent?: string; into?: string; event?: string; start?: string; end?: string; first?: string }>();
  const t = useTheme();
  const router = useRouter();
  const say = useSay();
  const qc = useQueryClient();
  const now = today();
  // the kinds asked for; "notes" is every kind of note there is room for, then people, places and orgs
  const anyNote = p.kinds === "notes";
  const outline = useNotes({ place: "pages", pageId: null, todoView: "open", todoWho: "", treeShowDone: false });
  const limits = useQuery({ queryKey: ["limits"], enabled: anyNote, queryFn: () => api.limits().catch(() => null), staleTime: 60_000 });
  const kinds = !anyNote ? (p.kinds ?? "todo").split(",") : [...(outline.data?.addKinds ?? []), ...PEOPLE_KINDS.map((x) => x.kind).filter((k) => canAddKind(limits.data, k))];
  const [picked, setPicked] = useState(p.first ?? "");
  const kind = kinds.includes(picked) ? picked : kinds[0] ?? "note";
  const todo = kind === "todo";
  // who has to-dos already: the likely answers to "who does it"
  const lists = useNotes({ place: "todos", pageId: null, todoView: "open", todoWho: "", treeShowDone: false });
  const whos = lists.data?.whos ?? [];
  const everyone = useAssignees();
  const [name, setName] = useState("");
  const [who, setWho] = useState("");
  const [due, setDue] = useState("");
  const [open, setOpen] = useState<"" | "day" | "who">("");
  const ranged = !!p.event && !!p.end && p.end !== p.start;
  const days: string[] = ranged ? [p.start!, p.end!].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)) : p.event ? [] : [now, addDays(now, 1), addDays(now, 7)];
  const save = useMutation({
    mutationFn: async () => {
      if (ranged && !due) throw new Error("Pick the day it is due: the event lasts more than one.");
      const meta = todo ? { status: "open", ...(due ? { due } : {}), ...(who.trim() ? { assignee: who.trim().toLowerCase() } : {}) } : undefined;
      const made = await api.addEntity({ kind, name: name.trim(), ...(p.parent ? { parent_id: p.parent } : {}), ...(meta ? { meta } : {}) });
      if (p.event) await api.editEntity(made.id, { project: p.event } as never);
      return made.id;
    },
    onSuccess: (id) => {
      haptic.good();
      say(p.event ? "Task added" : "Added");
      router.back();
      // a new note is opened to write in; a to-do joins the list one was looking at
      if (anyNote) router.push(entryPath(kind, id) as never);
    },
    onError: () => haptic.bad(),
    onSettled: () => qc.invalidateQueries(),
  });
  const submit = () => { if (name.trim() && !save.isPending) save.mutate(); };
  const strip = (children: React.ReactNode) => (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" style={{ marginHorizontal: -20, flexGrow: 0 }} contentContainerStyle={{ gap: 8, paddingHorizontal: 20 }}>{children}</ScrollView>
  );
  const title = p.event ? "New task" : anyNote ? "New note" : kinds.length > 1 ? "Add inside" : p.parent ? "New step" : "New to-do";
  return (
    <Sheet title={title}>
      {p.into ? <Text numberOfLines={1} style={{ color: t.muted, fontSize: size.small, marginTop: -10 }}>in {p.into}</Text> : null}
      {kinds.length > 1 ? strip(kinds.map((k) => <Chip key={k} text={kindName(k)} on={k === kind} onPress={() => { haptic.tick(); setPicked(k); }} />)) : null}
      <Input label="Name" autoFocus value={name} onChangeText={setName} onSubmitEditing={submit} returnKeyType="done" submitBehavior="submit" placeholder={todo ? "What needs doing?" : "Name"} style={{ fontSize: 18 }} />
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
