// An entry's picture: shown when it has one, with Add, Replace and Remove where the install keeps pictures. On the web a picture
// is picked with the browser's file chooser and shrunk before it is sent (ui/src/picture.ts); a phone shows pictures for now.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createElement, useRef, useState } from "react";
import { Image, Platform, View } from "react-native";
import { errorText } from "../core/notes";
import { PICTURE_MIMES, api, caps, pictureOf, preparePicture } from "../core/shared";
import { Btn } from "./bits";
import { confirm } from "./confirm";
import { useSay } from "./status";
import { radius } from "./theme";

/** The file chooser, hidden; `open()` shows it. Web only. */
export function useFilePicker(onPick: (file: File) => void) {
  const input = useRef<HTMLInputElement | null>(null);
  const element = Platform.OS === "web" ? createElement("input", {
    ref: input, type: "file", accept: PICTURE_MIMES.join(","), "aria-label": "Picture file", style: { display: "none" },
    onChange: (e: { target: HTMLInputElement }) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onPick(f); },
  }) : null;
  return { element, open: () => input.current?.click() };
}

export function Picture({ id, meta }: { id: string; meta: unknown }) {
  const qc = useQueryClient();
  const say = useSay();
  const p = pictureOf(meta);
  const url = useQuery({ queryKey: ["picture", p?.path], enabled: !!p, queryFn: () => api.pictureUrl(p!.path), staleTime: 10 * 60_000 });
  const [busy, setBusy] = useState(false);
  const canEdit = caps().pictures === true && Platform.OS === "web";
  const run = async (f: () => Promise<void>, done: string) => {
    setBusy(true);
    try { await f(); say(done); await qc.invalidateQueries(); }
    catch (e) { say(errorText(e), true); }
    setBusy(false);
  };
  const picker = useFilePicker((file) => void run(async () => api.setPicture(id, await preparePicture(file)), "Picture saved"));
  if (!p && !canEdit) return null;
  return (
    <View style={{ gap: 6 }}>
      {p && url.data ? <Image source={{ uri: url.data }} accessibilityLabel="Picture" resizeMode="contain" style={{ width: "100%", maxWidth: 480, aspectRatio: 4 / 3, borderRadius: radius }} /> : null}
      {canEdit ? (
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Btn text={p ? "Replace picture" : "Add picture"} onPress={picker.open} disabled={busy} />
          {p ? <Btn text="Remove picture" onPress={async () => {
            if (await confirm("Remove the picture?", "Remove")) void run(() => api.removePicture(id), "Picture removed");
          }} disabled={busy} /> : null}
          {picker.element}
        </View>
      ) : null}
    </View>
  );
}
