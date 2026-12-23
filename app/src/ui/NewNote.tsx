// The Notes tab's "New note" button: it pops a small form (a name, and what kind of note it is), makes the note and opens it.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { errorText, useNotes } from "../core/notes";
import { PEOPLE_KINDS, canAddKind } from "../core/people";
import { api, cap } from "../core/shared";
import { Btn, Meta, Seg } from "./bits";
import { useSay } from "./status";
import { radius, size, useTheme } from "./theme";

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
  const [name, setName] = useState("");
  // the kind last picked stays picked; an address that opens a folder (/notes?type=person) picks its kind
  const [kind, setKind] = useState(first ?? "");
  useEffect(() => { if (first) setKind(first); }, [first]);
  const picked = kinds.includes(kind) ? kind : kinds[0] ?? "note";
  const add = useMutation({
    mutationFn: (e: { kind: string; name: string }) => api.addEntity(e),
    onSuccess: (r, e) => {
      say("Added");
      setShown(false);
      setName("");
      router.push(open(e.kind, r.id) as never);
    },
    onSettled: () => qc.invalidateQueries(),
  });
  const show = () => { add.reset(); setShown(true); };
  const close = () => { if (!add.isPending) setShown(false); };
  const submit = () => { if (name.trim() && !add.isPending) add.mutate({ kind: picked, name: name.trim() }); };
  return (
    <>
      <View style={{ alignSelf: "flex-start" }}><Btn text="New note" tone="primary" onPress={show} disabled={!kinds.length} /></View>
      <Modal visible={shown} transparent animationType="fade" onRequestClose={close}>
        <Pressable style={styles.scrim} onPress={close} accessibilityLabel="Close">
          <Pressable role="dialog" aria-label="New note" style={[styles.sheet, { backgroundColor: t.raised, borderColor: t.grid }]} onPress={() => {}}>
            <Text role="heading" style={{ color: t.ink, fontSize: size.body, fontWeight: "600" }}>New note</Text>
            <TextInput value={name} onChangeText={setName} onSubmitEditing={submit} autoFocus placeholder="Name" placeholderTextColor={t.muted} aria-label="Name"
              style={[styles.input, { color: t.ink, borderColor: t.grid, backgroundColor: t.surface }]} />
            {kinds.length > 1 ? <Seg label="Kind" value={picked} options={kinds.map((k) => [k, cap(k)] as [string, string])} onChange={setKind} /> : null}
            {add.error ? <Meta>{errorText(add.error)}</Meta> : null}
            <View style={styles.buttons}>
              <Btn text="Cancel" onPress={close} />
              <Btn text="Create" tone="primary" onPress={submit} disabled={!name.trim() || add.isPending} />
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, justifyContent: "center", alignItems: "center", padding: 24, backgroundColor: "rgba(0,0,0,0.35)" },
  sheet: { gap: 12, padding: 16, borderWidth: 1, borderRadius: 14, width: "100%", maxWidth: 480 },
  input: { borderWidth: 1, borderRadius: radius, paddingHorizontal: 10, paddingVertical: 8, fontSize: size.input },
  buttons: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
});
