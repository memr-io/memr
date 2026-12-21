// A search box over a list the app already has: nothing shows until the person types, then the best matches drop down.
// The arrows move through them, Enter or a click picks one (and clears the box), Escape closes the list. What is picked
// shows above the box as chips; a press on one takes it out again. Used by the to-do editor's "Waiting on".
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { pickTodos } from "../core/shared";
import { Chip, Meta } from "./bits";
import { radius, size, useTheme } from "./theme";

type Option = { id: string; name: string };

export function PickField({ label, options, chosen, self, onChange, placeholder, empty }: {
  label: string;
  /** Everything that could be picked (the matches come from here). */
  options: Option[];
  /** The ids picked so far, in order. */
  chosen: string[];
  /** An id never offered (the entry being edited). */
  self: string;
  onChange: (ids: string[]) => void;
  placeholder?: string;
  /** Shown under the box when nothing is picked and the list is empty. */
  empty?: string;
}) {
  const t = useTheme();
  const [typed, setTyped] = useState("");
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState(-1);
  // closing on blur waits a moment, so a tap on a match lands first; focus or typing again cancels it
  const closing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reopen = () => { clearTimeout(closing.current); setOpen(true); };
  useEffect(() => () => clearTimeout(closing.current), []);
  useEffect(() => setPick(-1), [typed]);
  const names = new Map(options.map((o) => [o.id, o.name]));
  const list = open ? pickTodos(options, typed, chosen, self) : [];
  const choose = (o: Option) => { onChange([...chosen, o.id]); setTyped(""); setPick(-1); };
  return (
    <View style={{ gap: 6 }}>
      {chosen.length ? (
        <View role="group" aria-label={label} style={styles.chips}>
          {chosen.map((id) => <Chip key={id} text={`${names.get(id) ?? id}  ×`} on onPress={() => onChange(chosen.filter((x) => x !== id))} />)}
        </View>
      ) : null}
      <View style={styles.wrap}>
        <TextInput
          value={typed}
          onChangeText={(v) => { setTyped(v); reopen(); }}
          onSubmitEditing={() => { const o = list[pick] ?? (list.length === 1 ? list[0] : undefined); if (o) choose(o); }}
          blurOnSubmit={false}
          autoCorrect={false} spellCheck={false} autoComplete="off" textContentType="none" {...({ name: "memr-search", "data-1p-ignore": true } as object)}
          onFocus={reopen}
          onBlur={() => { closing.current = setTimeout(() => setOpen(false), 150); }}
          onKeyPress={(e) => {
            const k = e.nativeEvent.key;
            if (k === "Escape") setOpen(false);
            else if ((k === "ArrowDown" || k === "ArrowUp") && list.length) {
              (e as unknown as { preventDefault(): void }).preventDefault?.();
              setPick((p) => (k === "ArrowDown" ? Math.min(p + 1, list.length - 1) : Math.max(p - 1, -1)));
            }
          }}
          placeholder={placeholder}
          placeholderTextColor={t.muted}
          aria-label={`Search ${label}`}
          {...({ role: "combobox" } as object)}
          aria-expanded={list.length > 0}
          aria-autocomplete="list"
          style={[styles.box, { color: t.ink, borderColor: t.grid, backgroundColor: t.surface }]}
        />
        {list.length ? (
          <View style={[styles.list, { backgroundColor: t.raised, borderColor: t.grid }]} {...({ role: "listbox" } as object)} aria-label={`Matches for ${label}`}>
            {list.map((o, i) => (
              <Pressable key={o.id} role="option" aria-selected={i === pick} onPress={() => choose(o)} style={[styles.item, i === pick && { backgroundColor: t.page }]}>
                <Text numberOfLines={1} style={{ color: t.ink, fontSize: size.body }}>{o.name}</Text>
              </Pressable>
            ))}
          </View>
        ) : open && typed.trim() ? (
          <Meta>Nothing matches.</Meta>
        ) : !chosen.length && empty ? (
          <Meta>{empty}</Meta>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: "row", gap: 6, flexWrap: "wrap" },
  wrap: { maxWidth: 420 },
  box: { borderWidth: 1, borderRadius: radius, paddingHorizontal: 10, paddingVertical: 6, fontSize: size.input },
  // in the page's flow, pushing what is below down: floated over the page, the next field (its own layer on the web)
  // painted over it
  list: { marginTop: 4, borderWidth: 1, borderRadius: radius, paddingVertical: 4 },
  item: { paddingHorizontal: 10, paddingVertical: 8 },
});
