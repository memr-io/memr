// What the editors share: people, places and orgs for the link picker, whether entries can be kept private, and lane choices.
import { useQuery } from "@tanstack/react-query";
import { api } from "./shared";
import { useLanes } from "./lanes";

/** People, places and orgs, for linking an event to them. */
export const useEntities = () => useQuery({ queryKey: ["entities"], queryFn: () => api.entities(), staleTime: 60_000 });

/** A namespace with several members lets an entry be kept to its author. The hosted entry turns this on. */
let canPrivate = false;
export const setCanPrivate = (on: boolean) => { canPrivate = on; };
export const privateAllowed = () => canPrivate;

/** The lanes an event can go in: the shown ones, plus the one it is in now even if that is hidden. */
export function useLaneChoices(keep?: string | null): [string, string][] {
  return useLanes().filter((l) => !l.hidden || l.key === keep).map((l): [string, string] => [l.key, l.label]);
}
