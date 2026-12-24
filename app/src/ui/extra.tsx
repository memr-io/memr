// What a deployment adds to an event's card or an entry's page (the service's `extra` routes): a few lines, their credit,
// and on an entry's page a few actions (a field may offer the deployment's suggestions as the person types). memrd adds
// none, so nothing here shows on a self-hosted install.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Text, TextInput, View } from "react-native";
import { errorText } from "../core/notes";
import { api, type EntryExtra, type EventExtra, type ExtraAction } from "../core/shared";
import { Btn, Credits } from "./bits";
import { SuggestField } from "./SuggestField";
import { usePhone } from "./phone";
import { radius, size, useTheme } from "./theme";

/** The reader's locale (the browser's or the phone's language), which the extra lines may use for numbers and units. */
export function readerLocale(): string | undefined {
  const nav = (globalThis as { navigator?: { language?: string } }).navigator?.language;
  return nav || Intl.DateTimeFormat().resolvedOptions().locale || undefined;
}

/** Extra lines the service adds to an event, if any, with their credit. Asked apart from the event, and quietly: a card
 * that has none, or whose lines could not be had, looks as it always did. */
export function EventExtraInfo({ id }: { id: string }) {
  const t = useTheme();
  const phone = usePhone();
  const q = useQuery({ queryKey: ["event-extra", id], queryFn: () => api.eventExtra(id, readerLocale()), retry: false, staleTime: 10 * 60_000 });
  const x: EventExtra | undefined = q.data;
  if (!x?.lines?.length) return null;
  return (
    <View aria-label="More about this event" style={{ gap: 2 }}>
      {x.lines.map((line, i) => <Text key={i} style={{ color: t.ink2, fontSize: phone ? size.body : undefined }}>{line}</Text>)}
      <Credits credit={x.credit ?? []} />
    </View>
  );
}

/** Extra lines and actions the service adds to an entry's page, if any. Asked apart from the entry and quietly, like an
 * event's: a page with none, or whose extras could not be had, looks as it always did. An action's answer replaces what
 * shows (it may offer new actions, a choice among several, say); a refused one says why under the actions. */
export function EntryExtraInfo({ id }: { id: string }) {
  const t = useTheme();
  const phone = usePhone();
  const qc = useQueryClient();
  const key = ["entry-extra", id];
  const q = useQuery({ queryKey: key, queryFn: () => api.entryExtra(id, readerLocale()), retry: false, staleTime: 10 * 60_000 });
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  const act = useMutation({
    mutationFn: (a: { action: string; value?: string }) => api.entryExtraAct(id, a.action, a.value, readerLocale()),
    onMutate: () => setProblem(null),
    onSuccess: (x) => {
      qc.setQueryData(key, x);
      setOpened(false);
      setTyped({});
      // the action may have changed the entry (its history, what it shows)
      void qc.invalidateQueries({ queryKey: ["entity", id] });
    },
    onError: (e) => setProblem(errorText(e)),
  });
  const x: EntryExtra | undefined = q.data;
  // on a phone the actions wait behind a button once there is a line to read: they would fill the top of the page. A note asks
  // something of the reader, so its actions show.
  const folded = phone && !opened && !!x?.lines?.length && !!x.actions?.length && !x.note;
  const actions = folded ? [] : x?.actions ?? [];
  if (!x || (!x.lines?.length && !actions.length && !x.note)) return null;
  const input = { color: t.ink, borderColor: t.grid, backgroundColor: t.surface, borderWidth: 1, borderRadius: radius, paddingHorizontal: 10, paddingVertical: 6 };
  const run = (a: ExtraAction) => {
    const value = a.input != null ? (typed[a.id] ?? "").trim() : a.value;
    if (a.input != null && !value) return;
    act.mutate({ action: a.id, value });
  };
  const asking = actions.filter((a) => a.input != null);
  const buttons = actions.filter((a) => a.input == null);
  return (
    <View aria-label="More about this" style={{ gap: 6, zIndex: 10 /* a field's suggestions lie over what follows */ }}>
      {(x.lines ?? []).map((line, i) => <Text key={i} style={{ color: t.ink2, fontSize: phone ? size.body : undefined }}>{line}</Text>)}
      {x.note ? <Text role="status" style={{ color: t.ink }}>{x.note}</Text> : null}
      {asking.map((a) => (
        <View key={a.id} role="form" aria-label={a.label} style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center", zIndex: 10 }}>
          {a.suggest ? (
            <SuggestField field={a.suggest} value={typed[a.id] ?? ""} onChange={(v) => setTyped((m) => ({ ...m, [a.id]: v }))}
              onPick={(sug) => act.mutate({ action: a.id, value: sug.value })} onSubmit={() => run(a)}
              placeholder={a.input} label={a.input || a.label} locale={readerLocale()} disabled={act.isPending} />
          ) : <TextInput value={typed[a.id] ?? ""} onChangeText={(v) => setTyped((m) => ({ ...m, [a.id]: v }))} onSubmitEditing={() => run(a)}
            placeholder={a.input} placeholderTextColor={t.muted} aria-label={a.input || a.label} style={[input, { flex: 1, minWidth: 160, maxWidth: 360 }]} />}
          <Btn text={a.label} onPress={() => run(a)} disabled={act.isPending} />
        </View>
      ))}
      {buttons.length ? (
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          {buttons.map((a, i) => <Btn key={`${a.id}:${a.value ?? ""}:${i}`} text={a.label} onPress={() => run(a)} disabled={act.isPending} />)}
        </View>
      ) : null}
      {folded ? <View style={{ flexDirection: "row" }}><Btn text="Change…" onPress={() => setOpened(true)} /></View> : null}
      {problem ? <Text role="alert" style={{ color: t.danger }}>{problem}</Text> : null}
      <Credits credit={x.credit ?? []} />
    </View>
  );
}
