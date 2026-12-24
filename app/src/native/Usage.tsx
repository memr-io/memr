// Settings > Usage in the phone app: the numbers as tiles, what to change as rows that open the note meant, and the long lists (notes
// read, visits) as pages of their own. The browser's is ui/settings/Usage.tsx; both say what lib/usage.ts makes of the report.
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ago, api, describeUsage, suggestionGroups } from "../core/shared";
import { Meta } from "../ui/bits";
import { Busy } from "../ui/Busy";
import { NotLoaded } from "../ui/NotLoaded";
import { Screen } from "../ui/Screen";
import { msg } from "../ui/settings/bits";
import { ItemRow, ListPage, Row, RowGroup, Tiles } from "./Rows";

const FEW = 5;
const count = (n: number, w: string) => `${n.toLocaleString("en-US")} ${w}${n === 1 ? "" : "s"}`;

export function UsagePage() {
  const { part, key } = useLocalSearchParams<{ part?: string; key?: string }>();
  const router = useRouter();
  const q = useQuery({ queryKey: ["usage", 30], queryFn: () => api.usageReport!(30) });
  const open = (id: string) => router.push((id.startsWith("ev:") ? `/event/${encodeURIComponent(id)}` : `/entry/${encodeURIComponent(id)}`) as never);
  const more = (to: string, k = "") => router.push(`/section/usage?part=${to}${k ? `&key=${encodeURIComponent(k)}` : ""}` as never);
  const d = q.data ? describeUsage(q.data) : undefined;
  const list = { error: q.isError ? msg(q.error) : undefined, onRetry: () => void q.refetch() };
  if (part === "notes") {
    return <ListPage title="Notes read" data={d?.notes} {...list} keyOf={(n) => n.id} empty="No note has been read yet."
      row={(n) => <ItemRow title={n.name} facts={[count(n.reads, "read"), `in ${count(n.surfaced, "search").replace(/searchs$/, "searches")}`, n.size]} onPress={() => open(n.id)} />} />;
  }
  if (part === "visits") {
    return <ListPage title="Visits" data={d?.visits} {...list} keyOf={(v, i) => `${v.who}${i}`} empty="No visits yet."
      top={<Meta>A visit is one session of an assistant, or a run of calls with no pause over 15 minutes.</Meta>}
      row={(v) => <ItemRow title={v.app} facts={[v.at && ago(v.at), count(v.calls, "call"), v.searches > 0 && `${v.empty} of ${v.searches} searches found nothing`, v.notesRead > 0 && `${count(v.notesRead, "note")} read`]} />} />;
  }
  const groups = d ? suggestionGroups(d.suggestions) : [];
  if (part === "suggested") {
    const g = groups.find((x) => x.label === key);
    return <ListPage title={key ?? "Suggested"} data={d && (g?.items ?? [])} {...list} keyOf={(s, i) => `${s.names}${i}`} empty="Nothing to change." top={g?.advice ? <Meta>{g.advice}</Meta> : undefined}
      row={(s) => <ItemRow title={s.names} facts={[s.fact]} onPress={s.ids.length === 1 ? () => open(s.ids[0]) : undefined} />} />;
  }
  if (!q.data || !d) return <Screen title="Usage">{q.isError ? <NotLoaded error={q.error} onRetry={() => void q.refetch()} /> : <Busy />}</Screen>;
  if (d.empty) return <Screen title="Usage"><Meta>{d.notice || d.headline}</Meta><Meta>Once an assistant has used your notes, this page shows which ones it reads, how big they are, and which searches miss.</Meta></Screen>;
  const n = q.data.totals, num = (x: number) => x.toLocaleString("en-US");
  return (
    <Screen title="Usage">
      <Meta>{`How assistants found your notes in the last ${q.data.days} days.${d.notice ? ` ${d.notice}` : ""}`}</Meta>
      <Tiles label="Totals" items={[["Tool calls", num(n.calls)], ["Visits", num(n.visits)], ["Searches", num(n.searches)], ["Found nothing", n.searches ? `${Math.round((100 * n.empty_searches) / n.searches)}%` : "–"]]} />
      {d.missedWords.length ? <RowGroup title="Searches that found nothing" foot="The latest ones, and only yours.">{d.missedWords.slice(0, FEW).map((w) => <Row key={w} text={w} />)}</RowGroup> : null}
      {groups.map((g) => (
        <RowGroup key={g.label} title={g.label} foot={g.advice}>
          {g.items.slice(0, FEW).map((s, i) => <Row key={i} text={s.names} sub={s.fact} onPress={s.ids.length === 1 ? () => open(s.ids[0]) : undefined} />)}
          {g.items.length > FEW ? <Row text={`All ${g.items.length}`} onPress={() => more("suggested", g.label)} /> : null}
        </RowGroup>
      ))}
      {groups.length ? null : <Meta>Nothing to change yet: no note is read often enough to suggest it.</Meta>}
      <RowGroup title="Details" foot={d.privacy}>
        {d.notes.length ? <Row text="Notes read" value={num(d.notes.length)} onPress={() => more("notes")} /> : null}
        {d.visits.length ? <Row text="Latest visits" value={num(d.visits.length)} onPress={() => more("visits")} /> : null}
      </RowGroup>
    </Screen>
  );
}
