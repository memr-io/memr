// A ```mermaid block on the web: public/diagram.html in a frame with sandbox="allow-scripts" (no same-origin, so the diagram
// page cannot reach the app, its storage or its cookies). The frame says it is ready, gets the diagram's text and memr's colors
// by postMessage, and answers with its height. Mermaid (vendored, public/vendor/mermaid) is fetched only by that page, so a
// page without a diagram never loads it. On a phone the same page runs in a web view (Diagram.native.tsx).
import { createElement, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { diagramJob, readAnswer } from "../core/diagram";
import { size, useTheme } from "./theme";

const BASE = (process.env.EXPO_BASE_URL ?? "").replace(/\/$/, "");
export const DIAGRAM_PAGE = `${BASE}/diagram.html`;

export function Diagram({ source, fallback }: { source: string; fallback: ReactNode }) {
  const t = useTheme();
  const frame = useRef<HTMLIFrameElement | null>(null);
  const [height, setHeight] = useState(0);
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
      else if (a.event === "size") { setError(null); setHeight(a.height); }
      else setError(a.message || "Mermaid could not read it.");
    };
    globalThis.addEventListener("message", on);
    return () => globalThis.removeEventListener("message", on);
  }, []);
  useEffect(() => { post(); }, [job]);

  return (
    <View>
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
        style: { display: error ? "none" : "block", width: "100%", height: height || 48, border: 0, background: "transparent" },
      })}
    </View>
  );
}
