// A ```mermaid block on a phone: the deployment's diagram page (public/diagram.html, at the address the host gives in
// Extensions.diagramPage) in a small web view sized to the diagram. The diagram's text and memr's colors go in before the page
// loads (window.__memrDiagramJob) and through window.memrDiagram afterwards; the page answers with its height. The web view may
// not go anywhere else. Without a diagram page the block shows as its text. The web uses a sandboxed frame (Diagram.tsx).
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { WebView as WebViewOf } from "react-native-webview";
import { diagramJob, readAnswer } from "../core/diagram";
import { ext } from "../core/shared";
import { size, useTheme } from "./theme";

// react-native-webview types its props as `WebViewProps & P` with P = undefined, which TypeScript 6 reduces to never.
const WebView = WebViewOf<{}>;
type WebView = WebViewOf<{}>;

/** The page's address without a query, a fragment or ".html" (a host may redirect diagram.html to /diagram). */
const bare = (u: string) => u.split(/[?#]/)[0]!.replace(/\.html$/, "");

export function Diagram({ source, fallback }: { source: string; fallback: ReactNode }) {
  const t = useTheme();
  const page = ext().diagramPage;
  const view = useRef<WebView>(null);
  const [height, setHeight] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const job = useMemo(() => diagramJob(source, t), [source, t]);
  const first = useRef(`window.__memrDiagramJob = ${JSON.stringify(job)}; true;`);
  useEffect(() => {
    view.current?.injectJavaScript(`window.memrDiagram && window.memrDiagram(${JSON.stringify(job)}); true;`);
  }, [job]);

  if (!page) return <>{fallback}</>;
  if (error) {
    return (
      <View style={{ gap: 4 }}>
        {fallback}
        <Text role="alert" style={{ color: t.danger, fontSize: size.small }}>Diagram not drawn: {error}</Text>
      </View>
    );
  }
  return (
    <WebView
      ref={view}
      source={{ uri: page }}
      injectedJavaScriptBeforeContentLoaded={first.current}
      onMessage={(e) => {
        const a = readAnswer(e.nativeEvent.data);
        if (a?.event === "size") setHeight(a.height);
        else if (a?.event === "error") setError(a.message || "Mermaid could not read it.");
      }}
      onShouldStartLoadWithRequest={(r) => bare(r.url) === bare(page)}
      onError={() => setError("The diagram page did not load.")}
      setSupportMultipleWindows={false}
      scrollEnabled={false}
      incognito
      accessibilityLabel="Diagram"
      style={{ height: height || 48, backgroundColor: "transparent" }}
      containerStyle={{ backgroundColor: "transparent" }}
    />
  );
}
