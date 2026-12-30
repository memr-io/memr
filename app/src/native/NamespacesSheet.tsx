// The sheet of namespaces: tap one to show it, or add one where the plan has room.
import { useState } from "react";
import { ActivityIndicator, Platform, View } from "react-native";
import { Btn, Meta } from "../ui/bits";
import { Input } from "../ui/form";
import { haptic } from "../ui/haptics";
import { useNamespaces } from "../ui/Namespaces";
import { useLeave } from "../ui/nav-trail";
import { useTheme } from "../ui/theme";
import { PickRow } from "./PickRow";
import { Sheet } from "./Sheet";

export default function NamespacesSheet() {
  const t = useTheme();
  const leave = useLeave();
  const ns = useNamespaces();
  const [name, setName] = useState("");
  const [going, setGoing] = useState("");
  if (!ns) return <Sheet title="Spaces"><Meta>There is only this one.</Meta></Sheet>;
  const done = (ok: boolean) => { setGoing(""); if (ok && Platform.OS !== "web") leave(); }; // a browser is on its way to a page read afresh
  const pick = async (id: string) => {
    if (id === ns.active) return leave();
    haptic.tick(); setGoing(id);
    done(await ns.choose(id));
  };
  const add = async () => { if (name.trim() && !ns.busy) done(await ns.create(name.trim())); };
  return (
    <Sheet title="Spaces">
      <View role="list">
        {ns.all.map((n) => <PickRow key={n.id} text={n.name} on={n.id === ns.active} disabled={ns.busy} onPress={() => void pick(n.id)} right={going === n.id ? <ActivityIndicator color={t.accent} /> : undefined} />)}
      </View>
      {ns.canAdd ? (
        <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
          <Input label="New space name" placeholder="New space" value={name} onChangeText={setName} onSubmitEditing={() => void add()} maxLength={120} style={{ flex: 1 }} />
          <Btn text="Add" tone="primary" disabled={ns.busy || !name.trim()} onPress={() => void add()} />
        </View>
      ) : null}
    </Sheet>
  );
}
