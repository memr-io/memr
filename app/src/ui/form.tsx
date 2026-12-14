// Form pieces for the editors: a labelled field, a text input, a choice list, a check box with words, a date field and a
// problems list. On the web the choice list and the day picker are the browser's own controls.
import { createElement, useId, type ReactNode } from "react";
import { Platform, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from "react-native";
import { formatDigits } from "../core/shared";
import { Check } from "./Check";
import { pickerDay } from "./pick-day";
import { Disclosure } from "./icons";
import { NativeMenu } from "./NativeMenu";
import { radius, size, useTheme } from "./theme";
import { webSelectStyle } from "./web-select";

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  const t = useTheme();
  return (
    <View style={styles.field}>
      <Text style={{ color: t.ink2, fontSize: size.small, fontWeight: "600" }}>{label}{hint ? <Text style={{ color: t.muted, fontWeight: "400" }}>  {hint}</Text> : null}</Text>
      {children}
    </View>
  );
}

export function useInputStyle() {
  const t = useTheme();
  return [styles.input, { color: t.ink, borderColor: t.grid, backgroundColor: t.surface }];
}

export function Input(props: TextInputProps & { label: string }) {
  const t = useTheme();
  const look = useInputStyle();
  const { label, style, ...rest } = props;
  return <TextInput aria-label={label} placeholderTextColor={t.muted} {...rest} style={[look, style]} />;
}

/** One of a few values. The web gets a real <select>; a phone gets the system's menu (@react-native-menu/menu; a plain list in Expo Go) on a button
 * that shows the current value. */
export function Choice<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  const t = useTheme();
  const look = useInputStyle();
  if (Platform.OS === "web") {
    return createElement("select", {
      "aria-label": label, value: String(value),
      onChange: (e: { target: { value: string } }) => onChange(options.find(([v]) => String(v) === e.target.value)![0]),
      style: webSelectStyle(look as never, size.body),
    }, options.map(([v, text]) => createElement("option", { key: String(v), value: String(v) }, text)));
  }
  return (
    <NativeMenu title={label} options={options.map(([v, text]) => ({ id: String(v), title: text, on: v === value }))}
      onPick={(id) => onChange(options.find(([v]) => String(v) === id)![0])}>
      <View aria-label={label} role="button" style={[look, styles.menuButton]}>
        <Text style={{ color: t.ink, fontSize: size.body }}>{options.find(([v]) => v === value)?.[1] ?? ""}</Text>
        <Disclosure open color={t.muted} />
      </View>
    </NativeMenu>
  );
}

export function CheckField({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={() => onChange(!value)} style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
      <Check checked={value} onChange={onChange} label={label} />
      <Text style={{ color: t.ink }}>{label}{hint ? <Text style={{ color: t.muted, fontSize: size.small }}>  {hint}</Text> : null}</Text>
    </Pressable>
  );
}

/** YYYY, YYYY-MM or YYYY-MM-DD. Dashes go in as digits are typed (phones' number pads have none); the web adds a day picker. */
export function DateField({ label, value, onChange, disabled }: { label: string; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  const t = useTheme();
  const id = useId();
  // Only reformat while typing at the end (a longer value than before), so deleting a dash isn't fought.
  // A date that arrives all at once as digits (pasted, autofilled) is laid out too.
  const typed = (next: string) => onChange((next.length > value.length && next.startsWith(value)) || /^\d{5,8}$/.test(next) ? formatDigits(next) : next);
  return (
    <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
      <Input label={label} value={disabled ? "" : value} onChangeText={typed} editable={!disabled} inputMode="numeric" placeholder="YYYY-MM-DD"
        style={{ width: 140, opacity: disabled ? 0.5 : 1 }} />
      {Platform.OS === "web" ? createElement("input", {
        type: "date", id, "aria-label": `Pick a day for ${label}`, tabIndex: -1, disabled, value: pickerDay(value),
        onChange: (e: { target: { value: string } }) => { if (e.target.value) onChange(e.target.value); },
        style: { width: 36, border: `1px solid ${t.grid}`, borderRadius: radius, background: t.surface, color: t.ink, padding: 4, colorScheme: "light dark" },
      }) : null}
    </View>
  );
}

export function Problems({ list }: { list: string[] }) {
  const t = useTheme();
  if (!list.length) return null;
  return (
    <View role="alert" style={[styles.problems, { borderColor: t.danger }]}>
      {list.map((p) => <Text key={p} style={{ color: t.danger }}>• {p}</Text>)}
    </View>
  );
}

/** "More options": hidden until opened. */
export function More({ title, hint, open, onToggle, children }: { title: string; hint?: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ gap: 8 }}>
      <Pressable role="button" aria-expanded={open} onPress={onToggle} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <Disclosure open={open} color={t.accent} />
        <Text style={{ color: t.accent }}>{title}{hint ? <Text style={{ color: t.muted, fontSize: size.small }}>  {hint}</Text> : null}</Text>
      </Pressable>
      {open ? children : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: 4 },
  input: { borderWidth: 1, borderRadius: radius, paddingHorizontal: 10, paddingVertical: 6, fontSize: size.body },
  menuButton: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start" },
  problems: { borderWidth: 1, borderRadius: radius, padding: 8, gap: 2 },
});
