// The add form above a list: a to-do (My to-dos), a to-do or page inside a page, or a page (the outline).
import { useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { cap } from "../core/shared";
import { useAssignees } from "../core/used-words";
import { Btn, Seg } from "./bits";
import { useWide } from "./layout";
import { SuggestInput } from "./Suggest";
import { radius, size, useTheme } from "./theme";

export function AddForm({ placeholder, kinds, withWho, defaultWho = "", onAdd }: {
  placeholder: string; kinds: string[]; withWho?: boolean; defaultWho?: string;
  onAdd: (e: { kind: string; name: string; assignee: string }) => void;
}) {
  const t = useTheme();
  const wide = useWide();
  const [name, setName] = useState("");
  const [who, setWho] = useState(defaultWho);
  const [kind, setKind] = useState(kinds[0] ?? "todo");
  const whos = useAssignees();
  const submit = () => {
    if (!name.trim()) return;
    onAdd({ kind, name: name.trim(), assignee: who.trim() });
    setName("");
  };
  const input = [styles.input, { color: t.ink, borderColor: t.grid, backgroundColor: t.surface }];
  // On a phone the name takes the first line and who + Add share the second (the who box grows to fill it), rather
  // than who squeezing in beside the name and Add left alone on a third line.
  return (
    <View role="form" aria-label="Add" style={styles.row}>
      <TextInput value={name} onChangeText={setName} onSubmitEditing={submit} placeholder={placeholder} placeholderTextColor={t.muted} aria-label="Name" style={[input, { flexGrow: 1, flexBasis: withWho && !wide ? "100%" : 240, minWidth: 180 }]} />
      {withWho ? <SuggestInput label="Who does it" value={who} onChange={setWho} words={whos.words} onOpen={whos.onOpen} onSubmit={submit} placeholder="Unassigned" autoCapitalize="none" style={{ flexGrow: 1, flexBasis: 100, maxWidth: wide ? 200 : undefined }} /> : null}
      {kinds.length > 1 ? <Seg label="Add as" value={kind} options={kinds.map((k) => [k, k === "todo" ? "To-do" : cap(k)] as [string, string])} onChange={setKind} /> : null}
      <Btn text="Add" tone="primary" onPress={submit} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginVertical: 4 },
  input: { borderWidth: 1, borderRadius: radius, paddingHorizontal: 10, paddingVertical: 6, fontSize: size.input },
});
