// The markdown editor: a text box with a toolbar, list continuation on Enter, Write / Preview (and Split when wide), and a
// word count. Typing [[ and part of a name offers the entries to link to. The edits themselves are lib/mdedit-ops.ts.
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ComponentRef } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from "react-native";
import { api, mdops, plain } from "../core/shared";
import { Seg } from "./bits";
import { useInputStyle } from "./form";
import { WIDE } from "./layout";
import { Markdown } from "./Markdown";
import { usePhone } from "./phone";
import { SuggestList } from "./Suggest";
import { radius, size, useTheme } from "./theme";

type State = mdops.State;
type Tool = { id: string; glyph: string; label: string; run: (s: State) => State };
const wrap = (b: string, a = b, ph = "text") => (s: State) => mdops.toggleWrap(s, b, a, ph);
const line = (k: mdops.LineKind) => (s: State) => mdops.toggleLinePrefix(s, k);
const TOOLS: Tool[] = [
  { id: "h2", glyph: "H", label: "Heading", run: line("h2") },
  { id: "bold", glyph: "B", label: "Bold", run: wrap("**", "**", "bold text") },
  { id: "italic", glyph: "I", label: "Italic", run: wrap("*", "*", "italic text") },
  { id: "strike", glyph: "S", label: "Strikethrough", run: wrap("~~", "~~", "struck text") },
  { id: "code", glyph: "</>", label: "Inline code", run: wrap("`", "`", "code") },
  { id: "link", glyph: "Link", label: "Link", run: mdops.insertLink },
  { id: "wiki", glyph: "[[ ]]", label: "Link to another entry", run: wrap("[[", "]]", "Title") },
  { id: "bullet", glyph: "• List", label: "Bulleted list", run: line("bullet") },
  { id: "number", glyph: "1. List", label: "Numbered list", run: line("number") },
  { id: "task", glyph: "☐", label: "Task list", run: line("task") },
  { id: "quote", glyph: "❝", label: "Quote", run: line("quote") },
];
const KEYS: Record<string, string> = { b: "bold", i: "italic", e: "code", k: "link" };

type Mode = "write" | "preview" | "split";

export function MdEditor({ label, value, onChange, rows = 8, placeholder }: { label: string; value: string; onChange: (v: string) => void; rows?: number; placeholder?: string }) {
  const t = useTheme();
  const look = useInputStyle();
  const phone = usePhone();
  const wide = useWindowDimensions().width >= WIDE;
  const [mode, setMode] = useState<Mode>("write");
  const [sel, setSel] = useState({ start: value.length, end: value.length });
  const box = useRef<ComponentRef<typeof TextInput>>(null);
  const shown: Mode = mode === "split" && !wide ? "write" : mode;

  const apply = (next: State) => {
    onChange(next.value);
    setSel({ start: next.start, end: next.end });
    box.current?.focus();
  };
  const run = (tool: Tool) => apply(tool.run({ value, start: sel.start, end: sel.end }));

  // [[ and at least two letters: entries whose names match, after a short pause. Escape puts the list away until the next letter.
  const link = shown === "preview" ? null : mdops.openLink({ value, start: sel.start, end: sel.end });
  const [asked, setAsked] = useState("");
  const [hidden, setHidden] = useState<string | null>(null);
  const [pick, setPick] = useState(0);
  useEffect(() => { setPick(0); const id = setTimeout(() => setAsked((link ?? "").trim()), 200); return () => clearTimeout(id); }, [link]);
  const found = useQuery({ queryKey: ["find", asked, 6], queryFn: ({ signal }) => api.find(asked, 6, signal), enabled: asked.length >= 2, staleTime: 10_000 });
  const hits = link !== null && link !== hidden && link.trim() === asked && asked.length >= 2 ? found.data ?? [] : [];
  const choose = (i: number) => apply(mdops.closeLink({ value, start: sel.start, end: sel.end }, hits[i].title, hits[i].id));

  // Enter on a list line carries the list on (or ends it when the item is empty): spotted as a newline typed at the caret.
  const changed = (next: string) => {
    if (next === value.slice(0, sel.start) + "\n" + value.slice(sel.end)) {
      const cont = mdops.continueList({ value, start: sel.start, end: sel.end });
      if (cont) return apply(cont);
    }
    onChange(next);
  };
  // Keyboard shortcuts and Tab to indent a list, where there is a keyboard (the web).
  type KeyEvent = { nativeEvent: { key: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean } };
  const key = (e: KeyEvent) => {
    const k = e.nativeEvent.key;
    const ev = e as unknown as { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; preventDefault(): void };
    const mod = ev.ctrlKey || ev.metaKey || e.nativeEvent.ctrlKey || e.nativeEvent.metaKey;
    const s = { value, start: sel.start, end: sel.end };
    if (hits.length && !mod && ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(k)) {
      ev.preventDefault?.();
      if (k === "Escape") setHidden(link);
      else if (k === "Enter" || k === "Tab") choose(pick);
      else setPick((p) => (p + (k === "ArrowDown" ? 1 : hits.length - 1)) % hits.length);
      return;
    }
    if (mod && KEYS[k.toLowerCase()]) {
      ev.preventDefault();
      run(TOOLS.find((x) => x.id === KEYS[k.toLowerCase()])!);
    } else if (k === "Tab") {
      const next = mdops.indentLines(s, Boolean(ev.shiftKey ?? e.nativeEvent.shiftKey));
      if (next) { ev.preventDefault(); apply(next); }
    }
  };

  const { words, chars } = mdops.stats(value);
  const editor = (
    <TextInput ref={box} aria-label={label} multiline value={value} placeholder={placeholder} placeholderTextColor={t.muted} onChangeText={changed} selection={sel}
      onSelectionChange={(e) => setSel(e.nativeEvent.selection)} onKeyPress={key as never}
      style={[look, { minHeight: rows * 22, textAlignVertical: "top", flex: 1 }, phone ? { lineHeight: 23 } : { fontFamily: "monospace" }]} />
  );
  const preview = (
    <View aria-label={`${label} preview`} style={[styles.preview, { borderColor: t.grid, minHeight: rows * 22 }]}>
      {value.trim() ? <Markdown text={value} /> : <Text style={{ color: t.muted }}>Nothing to preview.</Text>}
    </View>
  );
  // beside the tools; on a line of its own in the phone app, where the tools need the width
  const view = (
    <Seg label={`${label} view`} value={shown} onChange={setMode}
      options={wide ? [["write", "Write"], ["preview", "Preview"], ["split", "Split"]] : [["write", "Write"], ["preview", "Preview"]]} />
  );
  return (
    <View style={{ gap: phone ? 8 : 6 }}>
      {phone ? view : null}
      <View style={{ flexDirection: "row", flexWrap: wide ? "wrap" : "nowrap", gap: 4, alignItems: "center" }}>
        {shown !== "preview" ? (
          // On a narrow screen the tools stay on one line and scroll sideways, beside Write/Preview.
          <ScrollView horizontal={!wide} scrollEnabled={!wide} showsHorizontalScrollIndicator={false} style={wide ? undefined : { flex: 1 }}
            contentContainerStyle={{ flexDirection: "row", flexWrap: wide ? "wrap" : "nowrap", gap: 4, alignItems: "center" }}>
            {TOOLS.map((x) => (
              <Pressable key={x.id} role="button" aria-label={x.label} onPress={() => run(x)} hitSlop={phone ? 4 : undefined}
                style={({ pressed }) => (phone ? [styles.phoneTool, { backgroundColor: pressed ? t.grid : t.pageAlt }] : [styles.tool, { borderColor: t.grid }])}>
                <Text style={{ color: t.ink2, fontSize: phone ? 15 : size.small, fontWeight: x.id === "bold" ? "700" : "400", fontStyle: x.id === "italic" ? "italic" : "normal" }}>{x.glyph}</Text>
              </Pressable>
            ))}
          </ScrollView>
        ) : null}
        {!phone && (wide || shown === "preview") ? <View style={{ flex: 1 }} /> : null}
        {phone ? null : view}
      </View>
      {shown === "split" ? <View style={{ flexDirection: "row", gap: 8 }}>{editor}<View style={{ flex: 1 }}>{preview}</View></View> : shown === "preview" ? preview : editor}
      {hits.length ? <SuggestList label="links" items={hits.map((h) => ({ id: h.id, text: plain(h.title), hint: h.kind }))} pick={pick} onPick={choose} /> : null}
      <Text style={{ color: t.muted, fontSize: 12 }}>{words} {words === 1 ? "word" : "words"} · {chars} characters · markdown; [[Title]] links to another entry</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  phoneTool: { minWidth: 40, height: 36, borderRadius: 8, paddingHorizontal: 10, alignItems: "center", justifyContent: "center" },
  tool: { borderWidth: 1, borderRadius: radius, paddingHorizontal: 8, paddingVertical: 3 },
  preview: { borderWidth: 1, borderRadius: radius, padding: 10 },
});
