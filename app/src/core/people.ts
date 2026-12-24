// The People view's data: the people, places and orgs, one kind at a time. Pure (no React), so it can be tested with plain node.
import type { EntitySummary, Limits } from "./shared";

export type PeopleKind = "person" | "place" | "org";

/** The kinds the view switches between, in order, with the name of the list and of one of them. */
export const PEOPLE_KINDS: { kind: PeopleKind; label: string; one: string }[] = [
  { kind: "person", label: "People", one: "person" },
  { kind: "place", label: "Places", one: "place" },
  { kind: "org", label: "Orgs", one: "organization" },
];

/** The kind an address asks for (?kind=), people when it names none or one the view doesn't have. */
export const peopleKind = (param: string | undefined): PeopleKind =>
  PEOPLE_KINDS.find((x) => x.kind === param)?.kind ?? "person";

/** One kind's entries, by name (case and accents ignored, numbers in order). */
export function peopleOf(all: EntitySummary[], kind: PeopleKind): EntitySummary[] {
  return all.filter((e) => e.kind === kind).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));
}

/** How many of each kind there are. */
export function peopleCounts(all: EntitySummary[]): Record<PeopleKind, number> {
  const n: Record<PeopleKind, number> = { person: 0, place: 0, org: 0 };
  for (const e of all) if (e.kind in n) n[e.kind as PeopleKind]++;
  return n;
}

/** Whether the plan lets this kind be added. No plan to go by (self-hosted, or the lookup failed): yes, and the server decides. */
export const canAddKind = (limits: Limits | null | undefined, kind: PeopleKind | "event"): boolean =>
  !limits?.allowed_kinds || limits.allowed_kinds.includes("all") || limits.allowed_kinds.includes(kind);
