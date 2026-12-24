// The addresses of the timeline's graph, calendar and journal, in the phone app: the timeline, on that view (and month and day). The timeline
// already open is gone back to, not opened a second time over itself.
import { useFocusEffect, useLocalSearchParams, usePathname, useRouter } from "expo-router";
import { useCallback } from "react";

export default function TimelineAt() {
  const router = useRouter();
  const { m, d } = useLocalSearchParams<{ m?: string; d?: string }>();
  const path = usePathname();
  const view = path.endsWith("/graph") ? "graph" : path.endsWith("/journal") ? "journal" : "calendar";
  useFocusEffect(useCallback(() => {
    router.dismissTo(`/timeline?view=${view}${m ? `&m=${m}` : ""}${d ? `&d=${d}` : ""}` as never);
  }, [])); // eslint-disable-line react-hooks/exhaustive-deps -- once: the path changes as it leaves
  return null;
}
