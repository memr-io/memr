// The Notes tab's "New note" button: it pops a form (the type of note, its name, and what that type asks for:
// core/new-note.ts), makes the note and opens it.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { EMPTY_NOTE, insideOptions, newNote, noteForm, type NewNoteFields } from "../core/new-note";
import { errorText, useNotes } from "../core/notes";
import { PEOPLE_KINDS, canAddKind } from "../core/people";
import { api } from "../core/shared";
import { useSubkinds, useTags } from "../core/used-words";
import { Btn, Meta } from "./bits";
import { Choice, Field, Input } from "./form";
import { MdEditor } from "./MdEditor";
import { useSay } from "./status";
import { PickOne, SuggestInput } from "./Suggest";
import { size, useTheme } from "./theme";

const OUTLINE = { place: "pages", pageId: null, todoView: "open", todoWho: "", treeShowDone: false } as const;

/** `first`: the kind to pick (the folder the address opened), when it can be made. `open`: the new note's address. */
export function NewNote({ first, open }: { first?: string; open: (kind: string, id: string) => string }) {
  const t = useTheme();
  const say = useSay();
  const qc = useQueryClient();
  const router = useRouter();
  const q = useNotes(OUTLINE);
  const limits = useQuery({ queryKey: ["limits"], queryFn: () => api.limits().catch(() => null), staleTime: 60_000 });
  // notes first, then people, places and orgs the plan allows
  const kinds = q.data ? [...q.data.addKinds, ...PEOPLE_KINDS.map((x) => x.kind).filter((k) => canAddKind(limits.data, k))] : [];
  const [shown, setShown] = useState(false);
  const [f, setF] = useState<NewNoteFields>(EMPTY_NOTE);
  const set = (k: keyof NewNoteFields) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  // the kind last picked stays picked; an address that opens a folder (/notes?type=person) picks its kind
  const [kind, setKind] = useState(first ?? "");
  useEffect(() => { if (first) setKind(first); }, [first]);
  const picked = kinds.includes(kind) ? kind : kinds[0] ?? "note";
  const form = noteForm(picked);
  const pages = q.data?.body.type === "pages" ? insideOptions(q.data.body.nodes) : [];
  const subkinds = useSubkinds(picked);
  const tags = useTags(picked);
  const add = useMutation({
    mutationFn: (e: ReturnType<typeof newNote>) => api.addEntity(e),
    onSuccess: (r, e) => {
      say("Added");
      setShown(false);
      setF(EMPTY_NOTE);
      router.push(open(e.kind, r.id) as never);
    },
    onSettled: () => qc.invalidateQueries(),
  });
  const show = () => { add.reset(); setShown(true); };
  const close = () => { if (!add.isPending) setShown(false); };
  const submit = () => { if (f.name.trim() && !add.isPending) add.mutate(newNote(picked, f)); };
  return (
    <>
      <View style={{ alignSelf: "flex-start" }}><Btn text="New note" tone="primary" onPress={show} disabled={!kinds.length} /></View>
      <Modal visible={shown} transparent animationType="fade" onRequestClose={close}>
        <Pressable style={styles.scrim} onPress={close} accessibilityLabel="Close">
          <Pressable role="dialog" aria-label="New note" style={[styles.sheet, { backgroundColor: t.raised, borderColor: t.grid }]} onPress={() => {}}>
            <Text role="heading" style={{ color: t.ink, fontSize: size.body, fontWeight: "600" }}>New note</Text>
            <ScrollView style={styles.scroll} contentContainerStyle={styles.fields} keyboardShouldPersistTaps="handled">
              {kinds.length > 1 ? <Field label="Type"><Choice label="Type" value={picked} options={kinds.map((k) => [k, noteForm(k).title] as [string, string])} onChange={setKind} /></Field> : null}
              <Field label="Name"><Input label="Name" value={f.name} onChangeText={set("name")} onSubmitEditing={submit} autoFocus /></Field>
              {form.subkind ? <Field label={form.subkind.label}><SuggestInput {...form.subkind} value={f.subkind} onChange={set("subkind")} words={subkinds} onSubmit={submit} /></Field> : null}
              {form.tags ? <Field label={form.tags.label}><SuggestInput {...form.tags} many value={f.tags} onChange={set("tags")} words={tags.words} onOpen={tags.onOpen} onSubmit={submit} /></Field> : null}
              {form.inside && pages.length ? <Field label="Inside"><PickOne label="Inside" value={f.inside} none="Nothing (top level)" options={pages.map(([id, name]) => ({ id, name }))} onChange={set("inside")} /></Field> : null}
              <Field label={form.detail.label}><MdEditor {...form.detail} value={f.detail} onChange={set("detail")} rows={7} /></Field>
            </ScrollView>
            {add.error ? <Meta>{errorText(add.error)}</Meta> : null}
            <View style={styles.buttons}>
              <Btn text="Cancel" onPress={close} />
              <Btn text="Create" tone="primary" onPress={submit} disabled={!f.name.trim() || add.isPending} />
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, justifyContent: "center", alignItems: "center", padding: 24, backgroundColor: "rgba(0,0,0,0.35)" },
  sheet: { gap: 12, padding: 16, borderWidth: 1, borderRadius: 14, width: "100%", maxWidth: 680, maxHeight: "100%" },
  // out into the form's own padding, so the outline of the field being typed in is not cut off at the sides
  scroll: { flexGrow: 0, flexShrink: 1, marginHorizontal: -8 },
  fields: { gap: 12, paddingHorizontal: 8, paddingBottom: 4 },
  buttons: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
});
