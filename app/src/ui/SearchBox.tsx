// The header's search box: suggestions appear while typing (the host's find, after a short pause); the arrows pick one and
// Enter opens it, or Enter with none picked lists every match on the search page. Escape closes the list.
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { forwardRef, useEffect, useState, type ComponentRef } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { entryPath } from "../core/markdown";
import { api, describeDates, plain, type FindHit } from "../core/shared";
import { Marked } from "./Marked";
import { radius, size, useTheme } from "./theme";

export const SearchBox = forwardRef<ComponentRef<typeof TextInput>>(function SearchBox(_props, ref) {
  const t = useTheme();
  const router = useRouter();
  const [q, setQ] = useState("");
  const [typed, setTyped] = useState(""); // q after a pause
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState(-1);
  useEffect(() => { const id = setTimeout(() => setTyped(q.trim()), 250); return () => clearTimeout(id); }, [q]);
  const hits = useQuery({ queryKey: ["find", typed, 6], queryFn: ({ signal }) => api.find(typed, 6, signal), enabled: typed.length >= 2, staleTime: 10_000 });
  const list = open && typed.length >= 2 && q.trim() === typed ? hits.data ?? [] : [];
  useEffect(() => setPick(-1), [typed]);
  const go = (h: FindHit) => { setOpen(false); setQ(""); router.push(entryPath(h.kind, h.id) as never); };
  const submit = () => {
    const chosen = list[pick];
    if (chosen) return go(chosen);
    if (q.trim()) { setOpen(false); router.push({ pathname: "/search", params: { q: q.trim() } }); }
  };
  return (
    <View style={styles.wrap}>
      <TextInput
        ref={ref}
        value={q}
        onChangeText={(v) => { setQ(v); setOpen(true); }}
        onSubmitEditing={submit}
        // no autocorrect or capitals changing what is looked for
        autoCorrect={false} autoCapitalize="none" spellCheck={false}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150) /* a tap on a suggestion lands first */}
        onKeyPress={(e) => {
          const k = e.nativeEvent.key;
          if (k === "Escape") setOpen(false);
          else if ((k === "ArrowDown" || k === "ArrowUp") && list.length) {
            (e as unknown as { preventDefault(): void }).preventDefault?.();
            setPick((p) => (k === "ArrowDown" ? Math.min(p + 1, list.length - 1) : Math.max(p - 1, -1)));
          }
        }}
        placeholder="Search"
        placeholderTextColor={t.muted}
        accessibilityLabel="Search events, people and places"
        aria-expanded={list.length > 0}
        aria-autocomplete="list"
        returnKeyType="search"
        style={[styles.box, { color: t.ink, borderColor: t.grid, backgroundColor: t.page }]}
      />
      {list.length ? (
        <View {...({ role: "listbox" } as object)} aria-label="Suggestions" style={[styles.list, { backgroundColor: t.raised, borderColor: t.grid }]}>
          {list.map((h, i) => (
            <Pressable key={h.id} role="option" aria-selected={i === pick} onPress={() => go(h)}
              style={[styles.item, i === pick && { backgroundColor: t.page }]}>
              <Text numberOfLines={1} style={{ color: t.ink, fontSize: size.body }}>{plain(h.title)}</Text>
              <Text style={{ color: t.muted, fontSize: 12 }}>{h.kind === "event" ? describeDates(h as never) : h.kind}</Text>
              {h.snippet ? <Text numberOfLines={1} style={{ color: t.muted, fontSize: 12 }}><Marked text={plain(h.snippet)} query={typed} color={t.ink} /></Text> : null}
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: { minWidth: 120, maxWidth: 320, flexShrink: 1, flexGrow: 1, zIndex: 10 },
  box: { borderWidth: 1, borderRadius: radius, paddingHorizontal: 10, paddingVertical: 6, fontSize: size.input },
  list: { position: "absolute", top: "100%", left: 0, right: 0, marginTop: 4, borderWidth: 1, borderRadius: radius, paddingVertical: 4 },
  item: { paddingHorizontal: 10, paddingVertical: 6, gap: 1 },
});
