// A ```mermaid block on the web: public/diagram.html in a frame with sandbox="allow-scripts" (no same-origin, so the diagram
// page cannot reach the app, its storage or its cookies). The frame says it is ready, gets the diagram's text and memr's colors
// by postMessage, and answers with its height and the width it wants. Mermaid (vendored, public/vendor/mermaid) is fetched only
// by that page, so a page without a diagram never loads it. On a phone the same page runs in a web view (Diagram.native.tsx).
//
// The text column stops at 920px for reading and is centered; a diagram may grow past it, out evenly on both sides so it stays
// centered on the text, up to the screen's edges (less their padding), as wide as it wants and no wider. When one side has
// less room, it takes more from the other. A middle-button drag inside the frame pans it: sideways there, up and down here.
import { createElement, useContext, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { Text, View } from "react-native";
import { diagramJob, readAnswer } from "../core/diagram";
import { ScreenScroller } from "./scroller";
import { size, useTheme } from "./theme";

const EDGE = 16; // the screen's padding (Screen.tsx styles.page)

const BASE = (process.env.EXPO_BASE_URL ?? "").replace(/\/$/, "");
export const DIAGRAM_PAGE = `${BASE}/diagram.html`;

export function Diagram({ source, fallback }: { source: string; fallback: ReactNode }) {
  const t = useTheme();
  const frame = useRef<HTMLIFrameElement | null>(null);
  const box = useRef<ComponentRef<typeof View>>(null);
  const scroller = useContext(ScreenScroller);
  const [height, setHeight] = useState(0);
  const [want, setWant] = useState(0);
  // [the column's width here, the room to the screen's left edge, the room to its right edge]
  const [room, setRoom] = useState<[number, number, number]>([0, 0, 0]);
  const [error, setError] = useState<string | null>(null);
  const job = useMemo(() => diagramJob(source, t), [source, t]);
  const jobRef = useRef(job);
  jobRef.current = job;

  const post = () => frame.current?.contentWindow?.postMessage({ type: "memr-diagram-job", job: jobRef.current }, "*");

  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const a = readAnswer(e.data);
      if (!a) return;
      if (a.event === "ready") post();
      else if (a.event === "size") { setError(null); setHeight(a.height); setWant(a.width); }
      else if (a.event === "pan") scroller()?.scrollBy({ top: a.dy });
      else setError(a.message || "Mermaid could not read it.");
    };
    globalThis.addEventListener("message", on);
    return () => globalThis.removeEventListener("message", on);
  }, []);
  useEffect(() => { post(); }, [job]);

  useEffect(() => {
    const here = box.current as unknown as HTMLElement | null;
    const sc = scroller();
    if (!here || !sc || typeof ResizeObserver !== "function") return;
    const measure = () => {
      const r = here.getBoundingClientRect(), s = sc.getBoundingClientRect();
      // clientWidth leaves out the screen's own scrollbar
      const left = Math.max(0, Math.floor(r.left - s.left - EDGE)), right = Math.max(0, Math.floor(s.left + sc.clientWidth - EDGE - r.right));
      setRoom((o) => (o[0] === Math.floor(r.width) && o[1] === left && o[2] === right ? o : [Math.floor(r.width), left, right]));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(here);
    ro.observe(sc);
    return () => ro.disconnect();
  }, [scroller]);
  const [column, left, right] = room;
  const width = want > column && left + right > 0 ? Math.min(want, column + left + right) : null;
  // half the extra width goes left, or more when the right side runs out of room
  const shift = width ? Math.min(left, Math.max((width - column) / 2, width - column - right)) : 0;

  return (
    <View ref={box}>
      {error ? (
        <View style={{ gap: 4 }}>
          {fallback}
          <Text role="alert" style={{ color: t.danger, fontSize: size.small }}>Diagram not drawn: {error}</Text>
        </View>
      ) : null}
      {createElement("iframe", {
        ref: frame,
        src: DIAGRAM_PAGE,
        sandbox: "allow-scripts",
        title: "Diagram",
        loading: "lazy",
        referrerPolicy: "no-referrer",
        // React sets these through CSSOM, which memr.io's style-src allows (it refuses style="" in markup)
        style: { display: error ? "none" : "block", width: width ?? "100%", maxWidth: "none", marginLeft: shift ? -Math.round(shift) : 0, height: height || 48, border: 0, background: "transparent" },
      })}
    </View>
  );
}
