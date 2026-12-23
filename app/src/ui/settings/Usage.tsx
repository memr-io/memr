// Usage: how an assistant finds your notes (tool calls, missed searches, which notes it reads), from the deployment's report.
import { useQuery } from "@tanstack/react-query";
import { StyleSheet, Text, View } from "react-native";
import { api, describeUsage } from "../../core/shared";
import { size, useTheme } from "../theme";
import { usePhone } from "../phone";
import { H, P, msg } from "./bits";

function Table({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  const t = useTheme();
  // a phone has no room for five columns: each row is its name, with the rest named in a line under it
  if (usePhone()) {
    return (
      <View role="list">
        {rows.map(([name, ...rest], j) => (
          <View role="listitem" key={j} style={{ gap: 3, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.grid }}>
            <Text style={{ color: t.ink, fontSize: size.body }}>{name}</Text>
            <Text style={{ color: t.muted, fontSize: size.small, lineHeight: 18 }}>{rest.map((v, i) => `${head[i + 1]}: ${v}`).join(" · ")}</Text>
          </View>
        ))}
      </View>
    );
  }
  const cell = (c: string | number, i: number, strong = false) => (
    <Text key={i} style={{ flex: i === 0 ? 3 : 1, color: strong ? t.ink2 : t.ink, fontWeight: strong ? "600" : "400", fontSize: size.small, textAlign: i === 0 ? "left" : "right" }}>{c}</Text>
  );
  return (
    <View role="table" style={{ gap: 2 }}>
      <View role="row" style={{ flexDirection: "row", gap: 8 }}>{head.map((h, i) => cell(h, i, true))}</View>
      {rows.map((r, j) => <View role="row" key={j} style={{ flexDirection: "row", gap: 8 }}>{r.map((c, i) => cell(c, i))}</View>)}
    </View>
  );
}

export function UsageTab() {
  const q = useQuery({ queryKey: ["usage", 30], queryFn: () => api.usageReport!(30) });
  if (q.error) return <P tone="error">{msg(q.error)}</P>;
  if (!q.data) return <P tone="hint">Looking…</P>;
  const d = describeUsage(q.data);
  return (
    <View style={{ gap: 8 }}>
      <H>How your notes are found</H>
      {d.notice ? <P tone="hint">{d.notice}</P> : null}
      <P>{d.headline}</P>
      {d.empty ? <P tone="hint">Once an assistant has used your notes, this page shows which ones it reads, how big they are, and which searches miss.</P> : (
        <>
          <P>{d.searches}</P>
          {d.missedWords.length ? <P>Your latest searches that found nothing: {d.missedWords.map((w) => `“${w}”`).join(", ")}</P> : null}
          {d.suggestions.length ? (
            <View style={{ gap: 4 }}>
              <H>Suggested changes</H>
              {d.suggestions.map((s, i) => <P key={i}><Text style={{ fontWeight: "600" }}>{s.label}: </Text>{s.names}. <Text style={{ fontSize: size.small }}>{s.reason}</Text></P>)}
            </View>
          ) : <P tone="hint">Nothing to change yet: no note is read often enough to suggest it.</P>}
          {d.notes.length ? <><H>Notes read, by reads</H><Table head={["Note", "Size", "Reads", "Returned", "In searches"]} rows={d.notes.map((n) => [n.name, n.size, n.reads, n.served, n.surfaced])} /></> : null}
          {d.visits.length ? <><H>Calls per visit</H><Table head={["Visit", "Calls", "Searches", "Empty", "Notes read", "Returned"]} rows={d.visits.map((v) => [v.who, v.calls, v.searches, v.empty, v.notesRead, v.bytes])} /></> : null}
          <P tone="hint">{d.privacy} A visit is the client's session id when it sends one, otherwise a run of calls with no pause over 15 minutes.</P>
        </>
      )}
    </View>
  );
}
