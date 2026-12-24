// An entry's picture: shown when it has one, with a way to add, replace and remove it where the install keeps pictures. The web picks a
// file, the phone takes a photo or opens its library (picture-picker); either way it is shrunk before it is sent.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Image, View, type ImageStyle } from "react-native";
import { errorText } from "../core/notes";
import { api, caps, pictureOf } from "../core/shared";
import { Btn } from "./bits";
import { confirm } from "./confirm";
import { haptic } from "./haptics";
import { usePhone } from "./phone";
import { usePicturePicker } from "./picture-picker";
import { useSay } from "./status";
import { radius } from "./theme";

function useChange(id: string, has: boolean) {
  const qc = useQueryClient();
  const say = useSay();
  const phone = usePhone();
  const [busy, setBusy] = useState(false);
  const word = phone ? "photo" : "picture";
  const run = async (f: () => Promise<void>, done: string) => {
    setBusy(true);
    try { await f(); haptic.good(); say(done); await qc.invalidateQueries(); }
    catch (e) { haptic.bad(); say(errorText(e), true); }
    setBusy(false);
  };
  const remove = async () => {
    if (await confirm(`Remove the ${word}?`, "Remove")) void run(() => api.removePicture(id), phone ? "Photo removed" : "Picture removed");
  };
  const picker = usePicturePicker((p) => void run(async () => api.setPicture(id, await p.file()), phone ? "Photo saved" : "Picture saved"), has ? () => void remove() : undefined);
  return { busy, remove, picker };
}

export function Picture({ id, meta }: { id: string; meta: unknown }) {
  const p = pictureOf(meta);
  const phone = usePhone();
  const url = useQuery({ queryKey: ["picture", p?.path], enabled: !!p, queryFn: () => api.pictureUrl(p!.path), staleTime: 10 * 60_000 });
  const { busy, remove, picker } = useChange(id, !!p);
  // a phone's photo is as tall as it was taken, within reason; the web keeps one shape
  const [shape, setShape] = useState(4 / 3);
  const canEdit = caps().pictures === true;
  // on a phone an entry without one offers it at the end of its page (AddPhoto)
  if (!p && (!canEdit || phone)) return null;
  return (
    <View style={{ gap: 6 }}>
      {p && url.data ? <Image source={{ uri: url.data }} accessibilityLabel="Picture" resizeMode="contain" style={{ width: "100%", maxWidth: 480, aspectRatio: shape, borderRadius: radius }}
        onLoad={phone ? (e) => { const s = e.nativeEvent.source; if (s?.width && s.height) setShape(Math.max(3 / 4, s.width / s.height)); } : undefined} /> : null}
      {canEdit ? (
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Btn text={phone ? (busy ? "Saving…" : "Change photo") : p ? "Replace picture" : "Add picture"} onPress={picker.open} disabled={busy} />
          {p && !phone ? <Btn text="Remove picture" onPress={() => void remove()} disabled={busy} /> : null}
          {picker.element}
        </View>
      ) : null}
    </View>
  );
}

/** A small square of an event's picture, for its card on the graph; nothing until its link has come. */
export function Thumb({ path, side, style }: { path: string; side: number; style?: ImageStyle }) {
  const url = useQuery({ queryKey: ["picture", path, "small"], queryFn: () => api.pictureUrl(path, true), staleTime: 50 * 60_000, gcTime: 50 * 60_000 });
  return url.data ? <Image source={{ uri: url.data }} alt="" accessible={false} resizeMode="cover" style={[{ width: side, height: side, borderRadius: 6 }, style]} /> : null;
}

/** The phone app, at the end of an entry's page: add a photo to one that has none. */
export function AddPhoto({ id, meta }: { id: string; meta: unknown }) {
  const phone = usePhone();
  const { busy, picker } = useChange(id, false);
  if (!phone || pictureOf(meta) || caps().pictures !== true) return null;
  return <View style={{ alignSelf: "flex-start", marginTop: 6 }}><Btn text={busy ? "Saving…" : "Add a photo"} onPress={picker.open} disabled={busy} />{picker.element}</View>;
}
