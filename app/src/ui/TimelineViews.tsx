// Timeline's two views, the list and the graph, under one tab: a segmented control at the top of each switches between them.
import { useRouter } from "expo-router";
import { Seg } from "./bits";

export function TimelineViews({ at }: { at: "list" | "graph" }) {
  const router = useRouter();
  return <Seg label="Timeline view" value={at} options={[["list", "List"], ["graph", "Graph"]]}
    onChange={(v) => { if (v !== at) router.replace(v === "graph" ? "/timeline/graph" : "/timeline"); }} />;
}
