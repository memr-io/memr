// Choosing a picture on the web: the browser's file chooser. The phone's (picture-picker.native.ts) takes a photo or opens the library.
import { createElement, useRef } from "react";
import { PICTURE_MIMES, preparePicture } from "../core/shared";

/** A picture that was chosen: its name, a link to show it by where there is one, and the file to send, shrunk. */
export type Picked = { name: string; uri?: string; file: () => Promise<Blob> };

/** `open()` asks for a picture; `element` belongs on the page (the web's hidden file chooser). `onRemove` adds "Remove" to a phone's choices. */
export function usePicturePicker(onPick: (p: Picked) => void, _onRemove?: () => void) {
  const input = useRef<HTMLInputElement | null>(null);
  const element = createElement("input", {
    ref: input, type: "file", accept: PICTURE_MIMES.join(","), "aria-label": "Picture file", style: { display: "none" },
    onChange: (e: { target: HTMLInputElement }) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onPick({ name: f.name, file: () => preparePicture(f) }); },
  });
  return { element, open: () => input.current?.click() };
}
