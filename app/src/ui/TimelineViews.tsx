// Timeline's three views, the list, the graph and the calendar, under one tab: a segmented control at the top of each switches between them.
import { useRouter } from "expo-router";
import { Seg } from "./bits";

export function TimelineViews({ at }: { at: "list" | "graph" | "calendar" }) {
  const router = useRouter();
  return <Seg label="Timeline view" value={at} options={[["list", "List"], ["graph", "Graph"], ["calendar", "Calendar"]]}
    onChange={(v) => { if (v !== at) router.replace(v === "list" ? "/timeline" : `/timeline/${v}`); }} />;
}
