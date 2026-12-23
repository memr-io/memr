// A text field that asks the deployment for suggestions as the person types (`api.suggest`, after a short pause and from
// a few characters on): the arrows move through them, Enter or a click picks one, Escape closes the list, and Enter with
// none picked sends what was typed. Any field can use it by naming one the deployment offers suggestions for; an install
// that offers none answers none, and then this is a plain text field.
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { api, type FieldSuggestion, type FieldSuggestions } from "../core/shared";
import { Credits } from "./bits";
import { radius, size, useTheme } from "./theme";

/** Characters typed before suggestions are asked for. */
export const SUGGEST_FROM = 3;
/** The pause after typing before they are. */
export const SUGGEST_PAUSE_MS = 250;

/** What the deployment suggests for `value` in `field` (asked after a pause, from a few characters on, none when `off`),
 * and the text it was asked for: none while the person is still typing, when the deployment has none, or could not
 * answer. */
export function useFieldSuggestions(field: string, value: string, locale?: string, off = false): FieldSuggestions & { typed: string } {
  const [typed, setTyped] = useState(""); // value after a pause
  useEffect(() => { const id = setTimeout(() => setTyped(value.trim()), SUGGEST_PAUSE_MS); return () => clearTimeout(id); }, [value]);
  const asking = !off && typed.length >= SUGGEST_FROM;
  const q = useQuery({
    queryKey: ["suggest", field, typed, locale],
    queryFn: ({ signal }) => api.suggest(field, typed, locale, signal),
    enabled: asking,
    retry: false,
    staleTime: 60_000,
  });
  const now = asking && value.trim() === typed && q.data ? q.data : { suggestions: [], credit: [] };
  return { suggestions: now.suggestions ?? [], credit: now.credit ?? [], typed };
}

export function SuggestField({ field, value, onChange, onPick, onSubmit, placeholder, label, locale, disabled }: {
  /** The field's name, as the deployment gave it. */
  field: string;
  value: string;
  onChange: (v: string) => void;
  /** A suggestion was picked. */
  onPick: (s: FieldSuggestion) => void;
  /** Enter with no suggestion picked: use what was typed. */
  onSubmit: () => void;
  placeholder?: string;
  label: string;
  locale?: string;
  disabled?: boolean;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState(-1);
  // closing on blur waits a moment, so a tap on a suggestion lands first; focus or typing again cancels it
  const closing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reopen = () => { clearTimeout(closing.current); setOpen(true); };
  useEffect(() => () => clearTimeout(closing.current), []);
  const got = useFieldSuggestions(field, value, locale);
  useEffect(() => setPick(-1), [got.typed]);
  // quietly none when the deployment has none, or could not answer
  const list: FieldSuggestion[] = open ? got.suggestions : [];
  const choose = (s: FieldSuggestion) => { setOpen(false); onPick(s); };
  const submit = () => {
    const chosen = list[pick];
    if (chosen) return choose(chosen);
    setOpen(false);
    onSubmit();
  };
  return (
    <View style={styles.wrap}>
      <TextInput
        value={value}
        onChangeText={(v) => { onChange(v); reopen(); }}
        onSubmitEditing={submit}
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
        editable={!disabled}
        placeholder={placeholder}
        placeholderTextColor={t.muted}
        aria-label={label}
        {...({ role: "combobox" } as object)}
        aria-expanded={list.length > 0}
        aria-autocomplete="list"
        style={[styles.box, { color: t.ink, borderColor: t.grid, backgroundColor: t.surface }]}
      />
      {list.length ? (
        <View style={[styles.list, { backgroundColor: t.raised, borderColor: t.grid }]}>
          <View {...({ role: "listbox" } as object)} aria-label={`Suggestions for ${label}`}>
            {list.map((s, i) => (
              <Pressable key={`${s.value}:${i}`} role="option" aria-selected={i === pick} onPress={() => choose(s)}
                style={[styles.item, i === pick && { backgroundColor: t.page }]}>
                <Text numberOfLines={1} style={{ color: t.ink, fontSize: size.body }}>{s.label}</Text>
              </Pressable>
            ))}
          </View>
          {got.credit?.length ? <View style={styles.item}><Credits credit={got.credit} /></View> : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, minWidth: 160, maxWidth: 360 },
  box: { borderWidth: 1, borderRadius: radius, paddingHorizontal: 10, paddingVertical: 6, fontSize: size.input },
  // in the page's flow, pushing what is below down: floated over the page, the next field (its own layer on the web)
  // painted over it
  list: { marginTop: 4, borderWidth: 1, borderRadius: radius, paddingVertical: 4 },
  item: { paddingHorizontal: 10, paddingVertical: 6 },
});
