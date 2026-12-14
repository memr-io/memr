// A ```mermaid block on the web: public/diagram.html in a frame with sandbox="allow-scripts" (no same-origin, so the diagram
// page cannot reach the app, its storage or its cookies). The frame says it is ready, gets the diagram's text and memr's colors
// by postMessage, and answers with its height and the width it wants. Mermaid (vendored, public/vendor/mermaid) is fetched only
// by that page, so a page without a diagram never loads it. On a phone the same page runs in a web view (Diagram.native.tsx).
//
// The text column stops at 920px for reading; a diagram may grow past it, up to the screen's right edge (less its padding),
// as wide as it wants and no wider. A middle-button drag inside the frame pans it: sideways there, up and down here.
import { createElement, useContext, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { Text, View } from "react-native";
import { diagramJob, readAnswer } from "../core/diagram";
import { ScreenScroller } from "./Screen";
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
  // [the column's width here, the room from here to the screen's right edge]
  const [room, setRoom] = useState<[number, number]>([0, 0]);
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
      setRoom([Math.floor(r.width), Math.floor(s.left + sc.clientWidth - EDGE - r.left)]);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(here);
    ro.observe(sc);
    return () => ro.disconnect();
  }, [scroller]);
  const [column, edge] = room;
  const width = want > column && edge > column ? Math.min(want, edge) : null;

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
        style: { display: error ? "none" : "block", width: width ?? "100%", maxWidth: "none", height: height || 48, border: 0, background: "transparent" },
      })}
    </View>
  );
}
