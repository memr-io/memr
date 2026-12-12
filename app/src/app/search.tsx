// Search results: events and notes ranked by meaning and keywords together (whatever the host's find does).
import { useQuery } from "@tanstack/react-query";
import { Link, useLocalSearchParams } from "expo-router";
import { Text, View } from "react-native";
import { laneLook, useLanes } from "../core/lanes";
import { entryPath } from "../core/markdown";
import { errorText } from "../core/notes";
import { api, describeDates, plain, type FindHit } from "../core/shared";
import { Btn, Meta, Tag, ROW } from "../ui/bits";
import { Screen } from "../ui/Screen";
import { size, useTheme } from "../ui/theme";

export default function Search() {
  const { q = "" } = useLocalSearchParams<{ q?: string }>();
  const query = q.trim();
  const r = useQuery({ queryKey: ["find", query], queryFn: ({ signal }) => api.find(query, 30, signal), enabled: query.length >= 2 });
  return (
    <Screen title={query ? `Search: ${query}` : "Search"}>
      {query.length < 2 ? <Meta>Type at least two letters in the search box.</Meta> : null}
      {r.error ? <View style={{ gap: 6 }}><Meta>{errorText(r.error)}</Meta><Btn text="Retry" onPress={() => void r.refetch()} /></View> : null}
      {r.isFetching && !r.data ? <Meta>Searching…</Meta> : null}
      {r.data && !r.data.length ? <Meta>Nothing found.</Meta> : null}
      <View role="list">{(r.data ?? []).map((h) => <Hit key={h.id} h={h} />)}</View>
    </Screen>
  );
}

function Hit({ h }: { h: FindHit }) {
  const t = useTheme();
  const lanes = useLanes();
  const ev = h.kind === "event";
  const look = ev ? laneLook(lanes, h.lane ?? "other", t.lanes) : null;
  return (
    <View role="listitem" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: t.grid }}>
      {look ? <Text style={{ color: look.color, fontSize: 12 }}>● {look.label}</Text> : <Tag text={h.kind} />}
      <Link href={entryPath(h.kind, h.id) as never} {...ROW} style={{ color: t.ink, fontSize: size.body }}>{plain(h.title)}</Link>
      {ev ? <Meta>{describeDates(h as never)}</Meta> : null}
    </View>
  );
}
