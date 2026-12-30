// The header's namespace switcher, where the host has several namespaces (memr.io): pick which one the app shows, or add one
// when the plan allows. Switching reads everything again for the new namespace. The web uses a <select>; a phone a menu
// button showing the current namespace (the system menu), so the header fits beside the search box, and adding one opens a
// small sheet instead of a form in the header.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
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

/** The namespaces to pick from, and what picking or adding one does; `null` when there is nothing to switch. */
export function useNamespaces() {
  const ns = ext().namespaces;
  const qc = useQueryClient();
  const say = useSay();
  const list = useQuery({ queryKey: ["namespaces"], enabled: !!ns, queryFn: () => ns!.list(), staleTime: 60_000 });
  const allowance = useQuery({ queryKey: ["namespace-allowance"], enabled: !!ns?.allowance, queryFn: () => ns!.allowance!().catch(() => null), staleTime: 60_000 });
  const [busy, setBusy] = useState(false);
  const all = list.data ?? [];
  const canAdd = !!allowance.data?.canAdd && !!ns?.create;
  // One namespace and no room for another: nothing to switch.
  if (!ns || (all.length < 2 && !canAdd)) return null;

  const afterSwitch = async () => {
    // Everything on screen belongs to the old namespace: a web page starts afresh, a phone drops its cache.
    if (Platform.OS === "web") {
      // the sheet of spaces is a page here, and not the one to come back to
      const at = globalThis.location;
      if (at?.pathname.endsWith("/namespaces")) at.replace(at.pathname.replace(/namespaces$/, "todos")); else at?.reload();
      return;
    }
    ext().invalidate?.();
    await qc.resetQueries();
  };
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    try { await f(); await afterSwitch(); return true; }
    catch (e) { say(errorText(e), true); setBusy(false); return false; }
    // a web page is on its way out by now, and stays busy until it goes
    finally { if (Platform.OS !== "web") setBusy(false); }
  };
  const active = all.find((n) => n.active)?.id ?? all[0]?.id ?? "";
  return { all, active, canAdd, busy, note: allowance.data?.note, choose: (id: string) => run(() => ns.choose(id)), create: (name: string) => run(() => ns.create!(name)) };
}

/** The phone app's: the name of the namespace shown, in a tab's header, opening the sheet of them all (native/NamespacesSheet.tsx). */
export function NamespaceButton({ small }: { small?: boolean }) {
  const t = useTheme();
  const router = useRouter();
  const ns = useNamespaces();
  if (!ns) return null;
  const current = ns.all.find((n) => n.id === ns.active)?.name ?? "Space";
  return (
    <Pressable role="button" aria-label={`Space: ${current}`} hitSlop={12} onPress={() => router.push("/namespaces" as never)}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 3, maxWidth: 150, minHeight: small ? 18 : 36, paddingHorizontal: small ? 0 : 6, opacity: pressed ? 0.5 : 1 })}>
      <Text numberOfLines={1} style={{ color: small ? t.muted : t.accent, fontSize: small ? size.small : size.body, flexShrink: 1 }}>{current}</Text>
      <Disclosure open color={small ? t.muted : t.accent} />
    </Pressable>
  );
}

export function NamespaceSwitcher() {
  const t = useTheme();
  const ns = useNamespaces();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  if (!ns) return null;
  const { all, active, canAdd, busy } = ns;
  const choose = async (id: string) => { if (id === ADD) setAdding(true); else await ns.choose(id); };
  const create = async () => { if (name.trim()) await ns.create(name.trim()); };
  const input = [styles.box, { color: t.ink, borderColor: t.grid, backgroundColor: t.page }];

  const options: [string, string][] = [...all.map((n) => [n.id, n.name] as [string, string]), ...(canAdd ? [[ADD, "Add a space…"] as [string, string]] : [])];
  const cancel = () => { setAdding(false); setName(""); };
  const addForm = (
    <View style={styles.row}>
      <TextInput value={name} onChangeText={setName} onSubmitEditing={create} autoFocus placeholder="New space name"
        placeholderTextColor={t.muted} accessibilityLabel="New space name" style={[input, Platform.OS === "web" ? { minWidth: 160 } : styles.sheetInput]} editable={!busy} />
      <Pressable role="button" onPress={create} disabled={busy} style={[styles.btn, { backgroundColor: t.accent }]}><Text style={{ color: t.page, fontSize: size.small }}>Add</Text></Pressable>
      <Pressable role="button" onPress={cancel} style={styles.btn}><Text style={{ color: t.ink, fontSize: size.small }}>Cancel</Text></Pressable>
    </View>
  );

  if (Platform.OS === "web") {
    if (adding) return addForm;
    return createElement("select", {
      "aria-label": "Space", value: active, disabled: busy, title: ns.note,
      onChange: (e: { target: { value: string } }) => void choose(e.target.value),
      style: { ...webSelectStyle(input as never, size.small, "5px 8px"), maxWidth: 200, flexShrink: 1 },
    }, options.map(([v, text]) => createElement("option", { key: v, value: v }, text)));
  }
  // A phone: one button with the current namespace's name, opening the system menu of them all.
  const current = all.find((n) => n.id === active)?.name ?? "Space";
  return (
    <>
      <NativeMenu title="Space" options={options.map(([v, text]) => ({ id: v, title: text, on: v === active }))} onPick={(id) => void choose(id)}>
        <View role="button" aria-label={`Space: ${current}`} hitSlop={8} style={[styles.menuButton, { borderColor: t.grid, opacity: busy ? 0.5 : 1 }]}>
          <Text numberOfLines={1} style={{ color: t.ink, fontSize: size.small, flexShrink: 1 }}>{current}</Text>
          <Disclosure open color={t.muted} />
        </View>
      </NativeMenu>
      <Modal visible={adding} transparent animationType="fade" onRequestClose={cancel}>
        <Pressable style={styles.scrim} onPress={cancel} accessibilityLabel="Close">
          <Pressable style={[styles.sheet, { backgroundColor: t.raised, borderColor: t.grid }]} onPress={() => {}}>
            <Text role="heading" style={{ color: t.ink, fontSize: size.body, fontWeight: "600" }}>Add a space</Text>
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
