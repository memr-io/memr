import { useQuery } from "@tanstack/react-query";
import { DEFAULT_LANES, api, type LaneDef } from "./shared";

/** The namespace's lanes (labels, colors, order), falling back to the built-ins while they load or if the call fails. */
export function useLanes(): LaneDef[] {
  const q = useQuery({ queryKey: ["lanes"], queryFn: () => api.lanes(), staleTime: 5 * 60_000 });
  return q.data?.length ? q.data : DEFAULT_LANES;
}

/** Colors for custom lanes that were not given one (as ui/src/lanes.ts). */
const PALETTE = ["#7b61c9", "#2a9d8f", "#c0392b", "#3b82c4", "#b5651d", "#8e44ad", "#d6336c", "#4d8f3a"];

export function laneLook(lanes: LaneDef[], key: string, builtin: Record<string, string>): { label: string; color: string } {
  const i = lanes.findIndex((l) => l.key === key);
  const def = lanes[i];
  return { label: def?.label ?? DEFAULT_LANES.find((l) => l.key === key)?.label ?? key, color: def?.color || builtin[key] || PALETTE[Math.max(i, 0) % PALETTE.length] };
}
