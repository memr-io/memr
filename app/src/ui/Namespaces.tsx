// The header's namespace switcher, where the host has several namespaces (memr.io): pick which one the app shows, or add one
// when the plan allows. Switching reads everything again for the new namespace. The web uses a <select>; a phone a menu
// button showing the current namespace (the system menu), so the header fits beside the search box, and adding one opens a
// small sheet instead of a form in the header.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createElement, useState } from "react";
import { Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { errorText } from "../core/notes";
import { ext } from "../core/shared";
import { Disclosure } from "./icons";
import { NativeMenu } from "./NativeMenu";
import { useSay } from "./status";
import { webSelectStyle } from "./web-select";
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

  const active = all.find((n) => n.active)?.id ?? all[0]?.id ?? "";
  const options: [string, string][] = [...all.map((n) => [n.id, n.name] as [string, string]), ...(canAdd ? [[ADD, "Add a namespace…"] as [string, string]] : [])];
  const cancel = () => { setAdding(false); setName(""); };
  const addForm = (
    <View style={styles.row}>
      <TextInput value={name} onChangeText={setName} onSubmitEditing={create} autoFocus placeholder="New namespace name"
        placeholderTextColor={t.muted} accessibilityLabel="New namespace name" style={[input, Platform.OS === "web" ? { minWidth: 160 } : styles.sheetInput]} editable={!busy} />
      <Pressable role="button" onPress={create} disabled={busy} style={[styles.btn, { backgroundColor: t.accent }]}><Text style={{ color: t.page, fontSize: size.small }}>Add</Text></Pressable>
      <Pressable role="button" onPress={cancel} style={styles.btn}><Text style={{ color: t.ink, fontSize: size.small }}>Cancel</Text></Pressable>
    </View>
  );

  if (Platform.OS === "web") {
    if (adding) return addForm;
    return createElement("select", {
      "aria-label": "Namespace", value: active, disabled: busy, title: allowance.data?.note,
      onChange: (e: { target: { value: string } }) => void choose(e.target.value),
      style: { ...webSelectStyle(input as never, size.small, "5px 8px"), maxWidth: 200, flexShrink: 1 },
    }, options.map(([v, text]) => createElement("option", { key: v, value: v }, text)));
  }
  // A phone: one button with the current namespace's name, opening the system menu of them all.
  const current = all.find((n) => n.id === active)?.name ?? "Namespace";
  return (
    <>
      <NativeMenu title="Namespace" options={options.map(([v, text]) => ({ id: v, title: text, on: v === active }))} onPick={(id) => void choose(id)}>
        <View role="button" aria-label={`Namespace: ${current}`} hitSlop={8} style={[styles.menuButton, { borderColor: t.grid, opacity: busy ? 0.5 : 1 }]}>
          <Text numberOfLines={1} style={{ color: t.ink, fontSize: size.small, flexShrink: 1 }}>{current}</Text>
          <Disclosure open color={t.muted} />
        </View>
      </NativeMenu>
      <Modal visible={adding} transparent animationType="fade" onRequestClose={cancel}>
        <Pressable style={styles.scrim} onPress={cancel} accessibilityLabel="Close">
          <Pressable style={[styles.sheet, { backgroundColor: t.raised, borderColor: t.grid }]} onPress={() => {}}>
            <Text role="heading" style={{ color: t.ink, fontSize: size.body, fontWeight: "600" }}>Add a namespace</Text>
            {addForm}
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
  box: { borderWidth: 1, borderRadius: radius, paddingHorizontal: 8, paddingVertical: 5, fontSize: size.small },
  btn: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: radius },
  // as tall as the search box beside it; the name is cut short rather than pushing the search box off the row
  menuButton: { flexDirection: "row", alignItems: "center", gap: 4, maxWidth: 120, minHeight: 30, paddingHorizontal: 8, borderWidth: 1, borderRadius: radius, flexShrink: 1 },
  scrim: { flex: 1, justifyContent: "center", padding: 24, backgroundColor: "rgba(0,0,0,0.35)" },
  sheet: { gap: 12, padding: 16, borderWidth: 1, borderRadius: 14 },
  sheetInput: { flex: 1, minHeight: 44, fontSize: 16 },
});
