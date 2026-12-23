// The words already used in this namespace, for the fields that finish what is typed: kinds of people, places and orgs, tags,
// and who to-dos are given to. Tags and names take whole lists to find, so they are read when such a field is first opened.
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { COMMON_SUBKINDS, wordsByUse } from "../lib/suggest-words";
import { useEntities } from "./editing";
import { api } from "./shared";

const EVERY = "open,in_progress,done,archived";
const TAGGED = ["person", "place", "org", "project", "note", "topic", "goal", "todo"];
const rows = (kind: string) => api.notes(kind, kind === "todo" ? EVERY : undefined).catch(() => []);

/** What the people, places or orgs here are already called ("friend", "venue"), then common ones. */
export function useSubkinds(kind: string): string[] {
  const all = useEntities().data ?? [];
  return wordsByUse(all.filter((e) => e.kind === kind).map((e) => e.subkind), COMMON_SUBKINDS[kind]);
}

/** Every tag in use, those on entries of `kind` first. `onOpen` goes on the field: nothing is read before it. */
export function useTags(kind: string): { words: string[]; onOpen: () => void } {
  const [on, setOn] = useState(false);
  const q = useQuery({
    queryKey: ["used-tags"], enabled: on, staleTime: 60_000,
    queryFn: async () => Promise.all(TAGGED.map(async (k) => [k, (await rows(k)).flatMap((r) => r.tags ?? [])] as const)),
  });
  const got = q.data ?? [];
  return { words: wordsByUse(got.filter(([k]) => k === kind).flatMap(([, w]) => w), wordsByUse(got.flatMap(([, w]) => w))), onOpen: () => setOn(true) };
}

/** Everyone a to-do was ever given to. */
export function useAssignees(): { words: string[]; onOpen: () => void } {
  const [on, setOn] = useState(false);
  const q = useQuery({ queryKey: ["used-assignees"], enabled: on, staleTime: 60_000, queryFn: async () => (await rows("todo")).map((r) => (r.assignee ?? "").toLowerCase()) });
  return { words: wordsByUse(q.data ?? []), onOpen: () => setOn(true) };
}
