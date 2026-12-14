// memr's diagram page: draws one Mermaid diagram as SVG and reports its height, so the app can size the frame around it.
//
// The job is { source, dark, themeVariables, fontFamily }. It arrives
// - in a web browser: from the page that framed this one, by postMessage, after this page says it is ready;
// - in a phone's web view: as window.__memrDiagramJob (set before load), and later through window.memrDiagram(job).
// Answers go back the same way: { type: "memr-diagram", event: "ready" | "size" | "error", height?, message? }.
//
// Mermaid runs with securityLevel "strict": labels are text (no HTML, no scripts) and click handlers are off. The web app
// frames this page with sandbox="allow-scripts" only, so it has no access to the app, its storage or its cookies.
(() => {
  const root = document.getElementById("diagram");
  const send = (msg) => {
    const m = { type: "memr-diagram", ...msg };
    if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(m));
    else if (window.parent !== window) window.parent.postMessage(m, "*");
  };

  let height = -1;
  const report = () => {
    const h = Math.ceil(root.getBoundingClientRect().height);
    if (h !== height) { height = h; send({ event: "size", height: h }); }
  };
  if (typeof ResizeObserver === "function") new ResizeObserver(report).observe(root);

  let seq = 0;
  let last = "";
  async function draw(job) {
    if (!job || typeof job.source !== "string") return;
    const key = JSON.stringify(job);
    if (key === last) return;
    last = key;
    const n = ++seq;
    const mermaid = window.mermaid;
    if (!mermaid) { send({ event: "error", message: "Mermaid did not load." }); return; }
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      look: "classic", // flat, no drop shadows (memr style guide: cards are flat)
      theme: "base",
      darkMode: job.dark === true,
      fontFamily: job.fontFamily,
      themeVariables: { ...(job.themeVariables || {}), darkMode: job.dark === true },
    });
    try {
      const { svg } = await mermaid.render(`memr-diagram-${n}`, job.source);
      if (n !== seq) return; // a newer job started meanwhile
      root.innerHTML = svg;
      const label = root.querySelector("svg")?.getAttribute("aria-roledescription");
      root.setAttribute("aria-label", label ? `Diagram (${label})` : "Diagram");
      report();
    } catch (e) {
      if (n !== seq) return;
      // Mermaid leaves its own error drawing in the body; the app shows the text and the reason instead.
      for (const el of document.querySelectorAll(`[id^="dmemr-diagram-"]`)) el.remove();
      root.textContent = "";
      height = -1;
      send({ event: "error", message: String((e && e.message) || e).split("\n")[0] });
    }
  }

  window.memrDiagram = (job) => void draw(job);
  window.addEventListener("message", (e) => {
    if (e.source !== window.parent || !e.data || e.data.type !== "memr-diagram-job") return;
    void draw(e.data.job);
  });
  if (window.__memrDiagramJob) void draw(window.__memrDiagramJob);
  else send({ event: "ready" });
})();
