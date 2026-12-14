import { useQuery } from "@tanstack/react-query";
import { DEFAULT_LANES, api, type LaneDef } from "./shared";

/** The namespace's lanes (labels, colors, order), falling back to the built-ins while they load or if the call fails. */
export function useLanes(): LaneDef[] {
  const q = useQuery({ queryKey: ["lanes"], queryFn: () => api.lanes(), staleTime: 5 * 60_000 });
  return q.data?.length ? q.data : DEFAULT_LANES;
}

/** A lane's label and color: the color it was given, else the built-in lane's, else one from the theme's palette for
 * custom lanes (`t.newLanes`, which has light and dark versions). */
export function laneLook(lanes: LaneDef[], key: string, t: { lanes: Record<string, string>; newLanes: string[] }): { label: string; color: string } {
  const i = lanes.findIndex((l) => l.key === key);
  const def = lanes[i];
  return { label: def?.label ?? DEFAULT_LANES.find((l) => l.key === key)?.label ?? key, color: def?.color || t.lanes[key] || t.newLanes[Math.max(i, 0) % t.newLanes.length] };
}
