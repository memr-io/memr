// Search results: events and notes ranked by meaning and keywords together (whatever the host's find does).
import { useQuery } from "@tanstack/react-query";
import { Link, useIsFocused, useLocalSearchParams } from "expo-router";
import { Text, View } from "react-native";
import { laneLook, useLanes } from "../core/lanes";
import { entryPath } from "../core/markdown";
import { errorText } from "../core/notes";
import { api, describeDates, plain, type FindHit } from "../core/shared";
import { Btn, Meta, Tag, ROW } from "../ui/bits";
import SearchScreen from "../native/SearchScreen";
import { usePhone } from "../ui/phone";
import { Screen } from "../ui/Screen";
import { size, useTheme } from "../ui/theme";
import { Busy } from "../ui/Busy";
import { Marked } from "../ui/Marked";

export default function Search() {
  const phone = usePhone();
  // made afresh each time it opens, from the words in the address: a new search is empty, and Back to an old one has its words
  const focused = useIsFocused();
  return !phone ? <PageSearch /> : focused ? <SearchScreen /> : null;
}

function PageSearch() {
  const { q = "" } = useLocalSearchParams<{ q?: string }>();
  const query = q.trim();
  const r = useQuery({ queryKey: ["find", query], queryFn: ({ signal }) => api.find(query, 30, signal), enabled: query.length >= 2 });
  return (
    <Screen title={query ? `Search: ${query}` : "Search"}>
      {query.length < 2 ? <Meta>Type at least two letters in the search box.</Meta> : null}
      {r.error ? <View style={{ gap: 6 }}><Meta>{errorText(r.error)}</Meta><Btn text="Retry" onPress={() => void r.refetch()} /></View> : null}
      {r.isFetching && !r.data ? <Busy label="Searching…" /> : null}
      {r.data && !r.data.length ? <Meta>Nothing found.</Meta> : null}
      {r.data?.length ? <Meta>{r.data.length === 30 ? "The 30 best matches" : `${r.data.length} ${r.data.length === 1 ? "match" : "matches"}`}</Meta> : null}
      <View role="list">{(r.data ?? []).map((h) => <Hit key={h.id} h={h} query={query} />)}</View>
    </Screen>
  );
}

function Hit({ h, query }: { h: FindHit; query: string }) {
  const t = useTheme();
  const lanes = useLanes();
  const ev = h.kind === "event";
  const look = ev ? laneLook(lanes, h.lane ?? "other", t) : null;
  const summary = plain(h.summary ?? "").trim();
  // the text around what matched, so it shows why the hit was found; otherwise its summary
  const sample = plain(h.snippet ?? "").trim();
  return (
    <View role="listitem" style={{ gap: 2, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: t.grid }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 2 }}>
        {look ? <Text style={{ color: t.ink2, fontSize: 12 }}><Text style={{ color: look.color }}>● </Text>{look.label}</Text> : <Tag text={h.kind} />}
        <Link href={entryPath(h.kind, h.id) as never} {...ROW} style={{ color: t.ink, fontSize: size.body, flexShrink: 1 }}>{plain(h.title)}</Link>
        {ev ? <Meta>{describeDates(h as never)}</Meta> : null}
      </View>
      {/* a line of what it says, so two hits with the same name can be told apart without opening them */}
      {sample ? <Text numberOfLines={2} style={{ color: t.muted, fontSize: size.small }}><Marked text={sample} query={query} color={t.ink} /></Text>
        : summary ? <Text numberOfLines={2} style={{ color: t.muted, fontSize: size.small }}>{summary}</Text> : null}
    </View>
  );
}
