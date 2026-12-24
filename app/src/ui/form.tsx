// Form pieces for the editors: a labelled field, a text input, a choice list, a check box with words, a date field and a
// problems list. On the web the choice list and the day picker are the browser's own controls.
import { createElement, useId, useRef, useState, type ReactNode } from "react";
import { Keyboard, Platform, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from "react-native";
import { formatDigits } from "../core/shared";
import { Check } from "./Check";
import { DayPicker } from "./DayPicker";
import { pickerDay } from "./pick-day";
import { touch, usePhone } from "./phone";
import { CalendarIcon, Disclosure } from "./icons";
import { NativeMenu } from "./NativeMenu";
import { radius, size, useTheme } from "./theme";
import { webSelectStyle } from "./web-select";

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  const t = useTheme();
  // the hint is a sentence, so on a phone it goes under the field, where a whole line is free for it
  if (usePhone()) {
    return (
      <View style={{ gap: 6 }}>
        <Text style={{ color: t.ink2, fontSize: size.small, fontWeight: "600" }}>{label}</Text>
        {children}
        {hint ? <Text style={{ color: t.muted, fontSize: size.small, lineHeight: 17 }}>{hint[0].toUpperCase() + hint.slice(1)}</Text> : null}
      </View>
    );
  }
  return (
    <View style={styles.field}>
      <Text style={{ color: t.ink2, fontSize: size.small, fontWeight: "600" }}>{label}{hint ? <Text style={{ color: t.muted, fontWeight: "400" }}>  {hint}</Text> : null}</Text>
      {children}
    </View>
  );
}

export function useInputStyle() {
  const t = useTheme();
  if (usePhone()) return [styles.phoneInput, { color: t.ink, borderColor: t.grid, backgroundColor: t.surface }];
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
      style: webSelectStyle(look as never, size.input),
    }, options.map(([v, text]) => createElement("option", { key: String(v), value: String(v) }, text)));
  }
  return (
    <NativeMenu title={label} options={options.map(([v, text]) => ({ id: String(v), title: text, on: v === value }))}
      onPick={(id) => onChange(options.find(([v]) => String(v) === id)![0])}>
      <View accessible aria-label={`${label}: ${options.find(([v]) => v === value)?.[1] ?? ""}`} role="button" style={[look, styles.menuButton]}>
        <Text numberOfLines={1} style={{ color: t.ink, fontSize: size.body, flexShrink: 1 }}>{options.find(([v]) => v === value)?.[1] ?? ""}</Text>
        <Disclosure open color={t.muted} />
      </View>
    </NativeMenu>
  );
}

export function CheckField({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={() => onChange(!value)} style={{ flexDirection: "row", gap: usePhone() ? 12 : 8, alignItems: "center", minHeight: usePhone() ? touch.target : undefined }}>
      <Check checked={value} onChange={onChange} label={label} />
      <Text style={{ color: t.ink, flexShrink: 1, fontSize: usePhone() ? size.body : undefined }}>{label}{hint ? <Text style={{ color: t.muted, fontSize: size.small }}>  {hint}</Text> : null}</Text>
    </Pressable>
  );
}

/** YYYY, YYYY-MM or YYYY-MM-DD. Dashes go in as digits are typed (phones' number pads have none); the web adds a day picker. */
export function DateField({ label, value, onChange, disabled }: { label: string; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  const t = useTheme();
  const id = useId();
  const phone = usePhone();
  const [picking, setPicking] = useState(false);
  // Only reformat while typing at the end (a longer value than before), so deleting a dash isn't fought.
  // A date that arrives all at once as digits (pasted, autofilled) is laid out too.
  const typed = (next: string) => onChange((next.length > value.length && next.startsWith(value)) || /^\d{5,8}$/.test(next) ? formatDigits(next) : next);
  // The browser's own date input draws its calendar icon only in some browsers (Firefox and Safari show an empty box at
  // this width), so a button with our icon opens it instead; the input itself stays out of sight under the button.
  const picker = useRef<HTMLInputElement | null>(null);
  const open = () => {
    const el = picker.current;
    if (!el || disabled) return;
    try { el.showPicker(); } catch { el.focus(); el.click(); }
  };
  // a phone: type it, or open a month under the field and tap the day
  if (phone) {
    return (
      <View style={{ gap: 8 }}>
        <View style={{ justifyContent: "center" }}>
          <Input label={label} value={disabled ? "" : value} onChangeText={typed} editable={!disabled} inputMode="numeric" placeholder="YYYY-MM-DD" style={{ paddingRight: 44, opacity: disabled ? 0.5 : 1 }} />
          <Pressable role="button" aria-label={`Pick a day for ${label}`} aria-expanded={picking} disabled={disabled} onPress={() => { Keyboard.dismiss(); setPicking((x) => !x); }}
            style={({ pressed }) => ({ position: "absolute", right: 0, width: 44, height: 44, alignItems: "center", justifyContent: "center", opacity: disabled ? 0.4 : pressed ? 0.5 : 1 })}>
            <CalendarIcon color={picking ? t.accent : t.ink2} size={20} />
          </Pressable>
        </View>
        {picking && !disabled ? <DayPicker value={value} onPick={(d) => { onChange(d); setPicking(false); }} /> : null}
      </View>
    );
  }
  return (
    <View style={{ flexDirection: "row", gap: 4, alignItems: "center" }}>
      <Input label={label} value={disabled ? "" : value} onChangeText={typed} editable={!disabled} inputMode="numeric" placeholder="YYYY-MM-DD"
        style={{ flex: 1, minWidth: 112, maxWidth: 150, paddingHorizontal: 6, opacity: disabled ? 0.5 : 1 }} />
      {Platform.OS === "web" ? (
        <Pressable role="button" aria-label={`Pick a day for ${label}`} onPress={open} disabled={disabled}
          style={[styles.calendar, { borderColor: t.grid, backgroundColor: t.surface, opacity: disabled ? 0.5 : 1 }]}>
          <CalendarIcon color={t.ink2} size={18} />
          {createElement("input", {
            type: "date", id, ref: picker, "aria-hidden": true, tabIndex: -1, disabled, value: pickerDay(value),
            onChange: (e: { target: { value: string } }) => { if (e.target.value) onChange(e.target.value); },
            style: { position: "absolute", left: 0, bottom: 0, width: 1, height: 1, opacity: 0, border: 0, padding: 0, fontSize: 16, pointerEvents: "none", colorScheme: "light dark" },
          })}
        </Pressable>
      ) : null}
    </View>
  );
}

/** A line or a few, in a box that grows with them. Enter sends it, and the cursor stays for the next; Shift+Enter starts a new line. */
export function GrowInput({ onSubmit, value, style, ...p }: { label: string; value: string; onChangeText: (v: string) => void; onSubmit: () => void } & Pick<TextInputProps, "placeholder" | "autoFocus" | "style">) {
  const [tall, setTall] = useState(0);
  const web = Platform.OS === "web";
  return (
    <Input {...p} value={value} multiline rows={web ? 1 : undefined} submitBehavior="submit" returnKeyType="done" onSubmitEditing={web ? undefined : onSubmit}
      onKeyPress={!web ? undefined : (e) => {
        const k = e.nativeEvent as unknown as { key: string; shiftKey?: boolean; isComposing?: boolean };
        if (k.key === "Enter" && !k.shiftKey && !k.isComposing) { e.preventDefault(); onSubmit(); }
      }}
      // a phone grows the box itself (rows would hold it at one line there)
      onContentSizeChange={web ? (e) => setTall(e.nativeEvent.contentSize.height) : undefined}
      style={[{ textAlignVertical: "top" }, web ? ({ resize: "none", fieldSizing: "content", minHeight: 34, maxHeight: 240, height: value && tall ? tall + 2 : 34 } as object) : { maxHeight: 200 }, style]} />
  );
}

/** A name or title: one line in a browser; a phone wraps a long one, so all of it is seen, still without line breaks. */
export function TitleInput({ onChangeText, ...p }: { label: string; value: string; onChangeText: (v: string) => void }) {
  const phone = usePhone();
  return <Input {...p} multiline={phone} submitBehavior={phone ? "blurAndSubmit" : undefined} onChangeText={(v) => onChangeText(phone ? v.replace(/\s*\n\s*/g, " ") : v)} />;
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
      <Pressable role="button" aria-expanded={open} onPress={onToggle} style={{ flexDirection: "row", alignItems: "center", gap: 4, minHeight: usePhone() ? touch.target : undefined }}>
        <Disclosure open={open} color={t.accent} />
        <Text style={{ color: t.accent, flexShrink: 1, fontSize: usePhone() ? size.body : undefined }}>{title}{hint ? <Text style={{ color: t.muted, fontSize: size.small }}>  {hint}</Text> : null}</Text>
      </Pressable>
      {open ? children : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: 4 },
  phoneInput: { borderWidth: StyleSheet.hairlineWidth, borderRadius: touch.radius, borderCurve: "continuous", paddingHorizontal: 12, paddingVertical: 10, minHeight: touch.target, fontSize: size.input },
  input: { borderWidth: 1, borderRadius: radius, paddingHorizontal: 10, paddingVertical: 6, fontSize: size.input },
  menuButton: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start" },
  problems: { borderWidth: 1, borderRadius: radius, padding: 8, gap: 2 },
  calendar: { width: 32, height: 34, borderWidth: 1, borderRadius: radius, alignItems: "center", justifyContent: "center" },
});
