// Timeline's four views, the list, the graph, the calendar and the journal, under one tab: a segmented control at the top of each switches between them.
import { useRouter } from "expo-router";
import { Seg } from "./bits";

export function TimelineViews({ at }: { at: "list" | "graph" | "calendar" | "journal" }) {
  const router = useRouter();
  return <Seg label="Timeline view" value={at} options={[["list", "List"], ["graph", "Graph"], ["calendar", "Calendar"], ["journal", "Journal"]]}
    onChange={(v) => { if (v !== at) router.replace(v === "list" ? "/timeline" : `/timeline/${v}`); }} />;
}
