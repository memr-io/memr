// Keeps the browser tab's title on what the focused screen shows (lib/doc-title.ts has the format). Only the web has a tab.
import { useQuery } from "@tanstack/react-query";
import { useIsFocused } from "expo-router";
import { useEffect, useState } from "react";
import { Platform } from "react-native";
import { displayName } from "../lib/install-name";
import { docTitle } from "../lib/doc-title";
import { caps, ext } from "../core/shared";

let brand: string | null = null;
const listeners = new Set<(b: string) => void>();

/** The app's name as the tab shows it: the install's own name, else "memr". */
function currentBrand(): string { return brand ?? displayName(caps()); }

/** A self-hosted install was renamed: the tab takes the new name at once. */
export function setBrand(name: string | null | undefined) {
  brand = displayName({ name });
  for (const f of listeners) f(brand);
}

/** Title the tab after `page` while this screen is the one in view. */
export function useDocTitle(page: string) {
  const focused = useIsFocused();
  const ns = ext().namespaces;
  // the same query as the namespace switcher's, so it is read once
  const list = useQuery({ queryKey: ["namespaces"], enabled: Platform.OS === "web" && !!ns, queryFn: () => ns!.list(), staleTime: 60_000 });
  const all = list.data ?? [];
  const namespace = ns ? (all.find((n) => n.active) ?? all[0])?.name : undefined;
  const [b, setB] = useState(currentBrand);
  useEffect(() => { listeners.add(setB); return () => { listeners.delete(setB); }; }, []);
  useEffect(() => {
    if (Platform.OS !== "web" || !focused || typeof document === "undefined") return;
    document.title = docTitle(page, namespace, b);
  }, [focused, page, namespace, b]);
}
