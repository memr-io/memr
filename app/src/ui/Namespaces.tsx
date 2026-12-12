// The header's namespace switcher, where the host has several namespaces (memr.io): pick which one the app shows, or add one
// when the plan allows. Switching reads everything again for the new namespace.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createElement, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { errorText } from "../core/notes";
import { ext } from "../core/shared";
import { useSay } from "./status";
import { radius, size, useTheme } from "./theme";

const ADD = "__add";

export function NamespaceSwitcher() {
  const ns = ext().namespaces;
  const t = useTheme();
  const qc = useQueryClient();
  const say = useSay();
  const list = useQuery({ queryKey: ["namespaces"], enabled: !!ns, queryFn: () => ns!.list(), staleTime: 60_000 });
  const allowance = useQuery({ queryKey: ["namespace-allowance"], enabled: !!ns?.allowance, queryFn: () => ns!.allowance!().catch(() => null), staleTime: 60_000 });
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const all = list.data ?? [];
  const canAdd = !!allowance.data?.canAdd && !!ns?.create;
  // One namespace and no room for another: nothing to switch.
  if (!ns || (all.length < 2 && !canAdd)) return null;

  const afterSwitch = async () => {
    // Everything on screen belongs to the old namespace: a web page starts afresh, a phone drops its cache.
    if (Platform.OS === "web") { globalThis.location?.reload(); return; }
    ext().invalidate?.();
    await qc.resetQueries();
  };
  const choose = async (id: string) => {
    if (id === ADD) { setAdding(true); return; }
    setBusy(true);
    try { await ns.choose(id); await afterSwitch(); }
    catch (e) { say(errorText(e), true); setBusy(false); }
  };
  const create = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try { await ns.create!(name.trim()); await afterSwitch(); }
    catch (e) { say(errorText(e), true); setBusy(false); }
  };
  const input = [styles.box, { color: t.ink, borderColor: t.grid, backgroundColor: t.page }];

  if (adding) {
    return (
      <View style={styles.row}>
        <TextInput value={name} onChangeText={setName} onSubmitEditing={create} autoFocus placeholder="New namespace name"
          placeholderTextColor={t.muted} accessibilityLabel="New namespace name" style={[input, { minWidth: 160 }]} editable={!busy} />
        <Pressable role="button" onPress={create} disabled={busy} style={[styles.btn, { backgroundColor: t.accent }]}><Text style={{ color: t.page, fontSize: size.small }}>Add</Text></Pressable>
        <Pressable role="button" onPress={() => { setAdding(false); setName(""); }} style={styles.btn}><Text style={{ color: t.ink, fontSize: size.small }}>Cancel</Text></Pressable>
      </View>
    );
  }
  const active = all.find((n) => n.active)?.id ?? all[0]?.id ?? "";
  const options: [string, string][] = [...all.map((n) => [n.id, n.name] as [string, string]), ...(canAdd ? [[ADD, "Add a namespace…"] as [string, string]] : [])];
  if (Platform.OS === "web") {
    const flat = StyleSheet.flatten(input) as Record<string, unknown>;
    return createElement("select", {
      "aria-label": "Namespace", value: active, disabled: busy, title: allowance.data?.note,
      onChange: (e: { target: { value: string } }) => void choose(e.target.value),
      // plain CSS: this is a DOM element, so React Native's paddingHorizontal means nothing here, and the `font` shorthand
      // would wipe out fontSize and take the header's (an h1) 32px serif instead
      style: {
        borderWidth: flat.borderWidth, borderStyle: "solid", borderRadius: flat.borderRadius, borderColor: flat.borderColor, color: flat.color,
        backgroundColor: flat.backgroundColor, padding: "5px 8px", fontFamily: "system-ui, -apple-system, \"Segoe UI\", Roboto, sans-serif",
        fontSize: size.small, fontWeight: "normal", minWidth: 0, maxWidth: 200, flexShrink: 1,
      },
    }, options.map(([v, text]) => createElement("option", { key: v, value: v }, text)));
  }
  // A phone: the namespaces as a row of chips.
  return (
    <View role="radiogroup" aria-label="Namespace" style={styles.row}>
      {options.map(([v, text]) => (
        <Pressable key={v} role="radio" aria-checked={v === active} onPress={() => void choose(v)} disabled={busy}
          style={[styles.btn, { borderColor: v === active ? t.accent : t.grid, borderWidth: 1 }]}>
          <Text style={{ color: v === active ? t.accent : t.ink, fontSize: size.small }}>{text}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
  box: { borderWidth: 1, borderRadius: radius, paddingHorizontal: 8, paddingVertical: 5, fontSize: size.small },
  btn: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: radius },
});
