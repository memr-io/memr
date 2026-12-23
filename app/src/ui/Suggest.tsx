// Text fields that finish what is typed from a list the app has. SuggestInput takes any text and offers words already used (a
// relationship, a tag, who does it); PickOne picks one entry out of many by typing part of its name. The arrows move through
// the list, Enter or a click picks, Escape closes it. (Suggestions the deployment makes are SuggestField's.)
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View, type TextInputProps } from "react-native";
import { lastPart, matchEntries, matchWords, withPart } from "../lib/suggest-words";
import { Meta } from "./bits";
import { Input } from "./form";
import { radius, size, useTheme } from "./theme";

type Item = { id: string; text: string };

/** The list under a field; also the markdown editor's, for links. */
export function SuggestList({ label, items, pick, onPick }: { label: string; items: (Item & { hint?: string })[]; pick: number; onPick: (i: number) => void }) {
  const t = useTheme();
  return (
    <View style={[styles.list, { backgroundColor: t.raised, borderColor: t.grid }]} {...({ role: "listbox" } as object)} aria-label={`Suggestions for ${label}`}>
      {items.map((x, i) => (
        <Pressable key={x.id} role="option" aria-selected={i === pick} onPress={() => onPick(i)} style={[styles.item, i === pick && { backgroundColor: t.page }]}>
          <Text numberOfLines={1} style={{ color: t.ink, fontSize: size.body }}>{x.text}{x.hint ? <Text style={{ color: t.muted, fontSize: size.small }}>  {x.hint}</Text> : null}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function Combo({ label, text, items, onText, onPick, onEnter, onOpen, onClose, note, style, ...rest }: Omit<TextInputProps, "onSubmitEditing"> & {
  label: string; text: string; items: Item[]; onText: (v: string) => void; onPick: (id: string) => void;
  /** Enter with nothing in the list picked. */
  onEnter?: () => void;
  onOpen?: () => void; onClose?: () => void;
  /** Said under the field when it is open and the list is empty. */
  note?: string;
}) {
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState(-1);
  // closing on blur waits a moment, so a tap on a suggestion lands first; focus or typing again cancels it
  const closing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reopen = () => { clearTimeout(closing.current); setOpen(true); };
  const close = () => { clearTimeout(closing.current); setOpen(false); setPick(-1); onClose?.(); };
  useEffect(() => () => clearTimeout(closing.current), []);
  const list = open ? items : [];
  const choose = (id: string) => { onPick(id); close(); };
  return (
    <View style={style}>
      <Input {...rest} label={label} value={text}
        onChangeText={(v) => { setPick(-1); onText(v); reopen(); }}
        onSubmitEditing={() => { const x = list[pick]; if (x) return choose(x.id); close(); onEnter?.(); }}
        submitBehavior="submit"
        autoCorrect={false} autoComplete="off" textContentType="none" {...({ "data-1p-ignore": true } as object)}
        onFocus={() => { onOpen?.(); reopen(); }}
        onBlur={() => { closing.current = setTimeout(close, 200); }}
        onKeyPress={(e) => {
          const k = e.nativeEvent.key;
          if (k === "Escape") close();
          else if ((k === "ArrowDown" || k === "ArrowUp") && (list.length || !open)) {
            (e as unknown as { preventDefault(): void }).preventDefault?.();
            reopen();
            setPick((p) => (k === "ArrowDown" ? Math.min(p + 1, items.length - 1) : Math.max(p - 1, -1)));
          }
        }}
        {...({ role: "combobox" } as object)} aria-expanded={list.length > 0} aria-autocomplete="list" />
      {list.length ? <SuggestList label={label} items={list} pick={pick} onPick={(i) => choose(list[i].id)} /> : open && note ? <Meta>{note}</Meta> : null}
    </View>
  );
}

/** Any text, with `words` offered to finish it. `many`: a comma separated list, finished a part at a time. */
export function SuggestInput({ value, onChange, words, many, onSubmit, ...rest }: Omit<TextInputProps, "value" | "onChange" | "onSubmitEditing"> & {
  label: string; value: string; onChange: (v: string) => void; words: string[]; many?: boolean; onSubmit?: () => void;
  /** The field was opened: a good time to load the words. */
  onOpen?: () => void;
}) {
  const { before, typed } = many ? lastPart(value) : { before: [], typed: value };
  return <Combo {...rest} text={value} onText={onChange} onEnter={onSubmit} items={matchWords(words, typed, before).map((w) => ({ id: w, text: w }))}
    onPick={(w) => onChange(many ? withPart(value, w) : w)} />;
}

/** One entry out of many, by name. What is typed only looks for one: the choice changes when one is picked, or None is. */
export function PickOne({ label, value, options, none, onChange, placeholder, onOpen }: {
  label: string; value: string; options: { id: string; name: string }[];
  /** What having none is called (picks ""). */
  none: string;
  onChange: (id: string) => void; placeholder?: string; onOpen?: () => void;
}) {
  const [typed, setTyped] = useState<string | null>(null); // null: not looking, the field shows the choice
  const chosen = options.find((o) => o.id === value);
  const hits = matchEntries(options.filter((o) => o.id !== value), typed ?? "");
  const items = [...(value && !typed?.trim() ? [{ id: "", text: none }] : []), ...hits.map((o) => ({ id: o.id, text: o.name }))];
  return <Combo label={label} text={typed ?? chosen?.name.trim() ?? ""} placeholder={placeholder ?? none} selectTextOnFocus onOpen={onOpen}
    onText={setTyped} items={items} onPick={onChange} onClose={() => setTyped(null)} onEnter={() => { if (typed?.trim() && hits[0]) onChange(hits[0].id); }}
    note={typed?.trim() ? "Nothing matches." : undefined} />;
}

const styles = StyleSheet.create({
  // in the page's flow, pushing what is below down: floated over the page, the next field (its own layer on the web)
  // painted over it
  list: { marginTop: 4, borderWidth: 1, borderRadius: radius, paddingVertical: 4 },
  item: { paddingHorizontal: 10, paddingVertical: 8 },
});
