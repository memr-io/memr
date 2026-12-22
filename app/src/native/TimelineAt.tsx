// The addresses of the timeline's graph and calendar, in the phone app: the timeline, on that view (and month and day).
import { Redirect, useLocalSearchParams, usePathname } from "expo-router";

export default function TimelineAt() {
  const { m, d } = useLocalSearchParams<{ m?: string; d?: string }>();
  const view = usePathname().endsWith("/graph") ? "graph" : "calendar";
  return <Redirect href={`/timeline?view=${view}${m ? `&m=${m}` : ""}${d ? `&d=${d}` : ""}` as never} />;
}
