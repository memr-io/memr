// The phone app's search: the field is focused as the screen opens, and what matches lists under it while typing.
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { ActivityIndicator, FlatList, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { laneLook, useLanes } from "../core/lanes";
import { entryPath } from "../core/markdown";
import { niceDates } from "../core/nice-dates";
import { api, cap, plain, type FindHit } from "../core/shared";
import { PressRow } from "../ui/bits";
import { ActionIcon } from "../ui/icons";
import { Marked } from "../ui/Marked";
import { NotLoaded } from "../ui/NotLoaded";
import { touch } from "../ui/phone";
import { useLeave } from "../ui/nav-trail";
import { size, useTheme } from "../ui/theme";

export default function SearchScreen() {
  const p = useLocalSearchParams<{ q?: string }>();
  const t = useTheme();
  const router = useRouter();
  const leave = useLeave();
  const insets = useSafeAreaInsets();
  const [text, setText] = useState(p.q ?? "");
  const [query, setQuery] = useState(text.trim()); // the text after a pause
  useEffect(() => { const id = setTimeout(() => setQuery(text.trim()), 250); return () => clearTimeout(id); }, [text]);
  // a browser keeps the words in the address, for Back and a page read again
  useEffect(() => { if (Platform.OS === "web" && query !== (p.q ?? "")) router.setParams({ q: query || undefined }); }, [query]); // eslint-disable-line react-hooks/exhaustive-deps
  const asked = query.length >= 2;
  const r = useQuery({ queryKey: ["find", query], queryFn: ({ signal }) => api.find(query, 30, signal), enabled: asked, placeholderData: keepPreviousData, staleTime: 10_000 });
  const hits = asked ? r.data ?? [] : [];
  const say = (words: string) => <Text style={{ color: t.muted, fontSize: size.body, textAlign: "center", paddingTop: 48, paddingHorizontal: 24 }}>{words}</Text>;
  return (
    <View style={{ flex: 1, backgroundColor: t.page, paddingTop: insets.top }}>
      <View style={styles.bar}>
        <View style={[styles.box, { backgroundColor: t.pageAlt }]}>
          {r.isFetching && asked ? <ActivityIndicator size="small" color={t.accent} style={{ width: 20 }} /> : <ActionIcon name="search" size={18} color={t.muted} />}
          <TextInput autoFocus={!p.q} value={text} onChangeText={setText} onSubmitEditing={() => setQuery(text.trim())} placeholder="Search" placeholderTextColor={t.muted} accessibilityLabel="Search events, people and places"
            autoCorrect={false} autoCapitalize="none" spellCheck={false} returnKeyType="search" clearButtonMode="while-editing" selectionColor={t.accent} style={[styles.input, { color: t.ink }]} />
        </View>
        <Pressable role="button" onPress={() => leave()} hitSlop={8} style={({ pressed }) => ({ minHeight: touch.target, justifyContent: "center", opacity: pressed ? 0.5 : 1 })}><Text style={{ color: t.accent, fontSize: 17 }}>Cancel</Text></Pressable>
      </View>
      <FlatList data={hits} keyExtractor={(h) => h.id} renderItem={({ item }) => <Hit h={item} query={query} />} keyboardShouldPersistTaps="handled" keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
        automaticallyAdjustKeyboardInsets contentContainerStyle={{ paddingHorizontal: touch.pad, paddingBottom: 24 + insets.bottom }}
        ItemSeparatorComponent={() => <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: t.grid }} />}
        ListEmptyComponent={r.error && asked ? <NotLoaded error={r.error} onRetry={() => void r.refetch()} />
          : !asked ? say("Search your events, notes, people and places.") : r.data && !r.isFetching ? say(`Nothing found for “${query}”.`) : <></>} />
    </View>
  );
}

function Hit({ h, query }: { h: FindHit; query: string }) {
  const t = useTheme();
  const router = useRouter();
  const lanes = useLanes();
  const look = h.kind === "event" ? laneLook(lanes, h.lane ?? "other", t) : null;
  // the text around what matched shows why it was found; else its summary
  const sample = plain(h.snippet ?? "").trim(), summary = plain(h.summary ?? "").trim();
  const what = look ? `${look.label} · ${niceDates(h as never)}` : h.kind === "todo" ? "To-do" : cap(h.kind);
  return (
    <PressRow onPress={() => router.push(entryPath(h.kind, h.id) as never)} style={{ gap: 2 }}>
      <Text numberOfLines={2} style={{ color: t.ink, fontSize: size.body, fontWeight: "500" }}>{plain(h.title)}</Text>
      <Text numberOfLines={1} style={{ color: t.muted, fontSize: size.small }}>{look ? <Text style={{ color: look.color }}>● </Text> : null}{what}</Text>
      {sample || summary ? <Text numberOfLines={2} style={{ color: t.ink2, fontSize: 14, lineHeight: 19 }}>{sample ? <Marked text={sample} query={query} color={t.ink} /> : summary}</Text> : null}
    </PressRow>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: touch.pad, paddingVertical: 6 },
  box: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 12, paddingHorizontal: 12, minHeight: 42 },
  // the box around it is what looks like the field, so a browser's ring around the words alone is left out
  input: { flex: 1, minWidth: 0, fontSize: 17, paddingVertical: 8, ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : {}) },
});
