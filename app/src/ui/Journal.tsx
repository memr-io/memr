// The journal's pieces, used by its view (app/timeline/journal.tsx) and under the calendar's picked day: the box that adds an entry
// for a day, and an entry as a row, with "Make important" to turn it into an ordinary event.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { IMPORTANT } from "../core/journal";
import { entryPath } from "../core/markdown";
import { errorText } from "../core/notes";
import { api, plain, type EventSummary } from "../core/shared";
import { Btn, PressRow, ROW } from "./bits";
import { Input } from "./form";
import { touch, usePhone } from "./phone";
import { useSay } from "./status";
import { size, useTheme } from "./theme";

/** One box: what happened, kept for `day` (YYYY-MM-DD). What was typed stays when saving fails. */
export function JournalBox({ day, placeholder }: { day: string; placeholder: string }) {
  const say = useSay();
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const add = useMutation({
    mutationFn: (title: string) => api.addJournal(title, day),
    onSuccess: (_, title) => { setText((now) => (now.trim() === title ? "" : now)); say("Added to your journal"); },
    onError: (e) => say(errorText(e), true),
    onSettled: () => qc.invalidateQueries(),
  });
  const submit = () => { if (text.trim() && !add.isPending) add.mutate(text.trim()); };
  return (
    <View role="form" aria-label="Add to the journal" style={{ flexDirection: "row", alignItems: "center", gap: 8, marginVertical: 4 }}>
      <View style={{ flex: 1 }}><Input label="What happened" value={text} onChangeText={setText} onSubmitEditing={submit} submitBehavior="submit" returnKeyType="done" placeholder={placeholder} /></View>
      <Btn text="Add" label="Add to the journal" tone="primary" onPress={submit} disabled={!text.trim() || add.isPending} />
    </View>
  );
}

export function JournalRow({ e }: { e: EventSummary }) {
  const t = useTheme();
  const phone = usePhone();
  const router = useRouter();
  const say = useSay();
  const qc = useQueryClient();
  const title = plain(e.title);
  const set = useMutation({
    mutationFn: (importance: number) => api.editEvent(e.id, { importance }),
    onSuccess: (_, n) => (n ? say("Now an event on your timeline", false, () => set.mutate(0)) : say("Back in the journal")),
    onError: (x) => say(errorText(x), true),
    onSettled: () => qc.invalidateQueries(),
  });
  const make = () => set.mutate(IMPORTANT);
  const only = e.private ? <Text style={{ color: t.muted, fontSize: size.small }}>Only you can see this</Text> : null;
  if (phone) {
    return (
      <View role="listitem" style={{ flexDirection: "row", alignItems: "center", marginRight: -touch.pad }}>
        <View style={{ flex: 1 }}>
          <PressRow onPress={() => router.push(entryPath("event", e.id) as never)} style={{ paddingVertical: 9, gap: 2 }}>
            <Text style={{ color: t.ink, fontSize: size.body, lineHeight: 21 }}>{title}</Text>
            {only}
          </PressRow>
        </View>
        <Pressable role="button" aria-label={`Make ${title} important`} onPress={make} disabled={set.isPending}
          style={({ pressed }) => ({ minHeight: touch.target, paddingHorizontal: touch.pad, justifyContent: "center", opacity: set.isPending || pressed ? 0.4 : 1 })}>
          <Text style={{ color: t.accent, fontSize: 15 }}>Make important</Text>
        </Pressable>
      </View>
    );
  }
  return (
    <View role="listitem" style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 }}>
      <View style={{ flex: 1 }}>
        <Link href={entryPath("event", e.id) as never} {...ROW} style={{ color: t.ink, fontSize: size.body }}>{title}</Link>
        {only}
      </View>
      <Btn text="Make important" label={`Make ${title} important`} onPress={make} disabled={set.isPending} />
    </View>
  );
}
