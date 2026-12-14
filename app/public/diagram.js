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

  // The height to size the frame to, and the width the diagram wants at full size (the app widens the frame past the text
  // column up to the window's edge when there is room).
  let sent = "";
  const report = () => {
    const h = Math.ceil(root.getBoundingClientRect().height);
    const w = Math.ceil(root.querySelector("svg")?.viewBox?.baseVal?.width || 0);
    if (`${h} ${w}` !== sent) { sent = `${h} ${w}`; send({ event: "size", height: h, width: w }); }
  };
  if (typeof ResizeObserver === "function") new ResizeObserver(report).observe(root);

  // Mermaid makes the SVG shrink to any width, which turned a wide flowchart's labels into 10px on a laptop and 5px on a
  // phone. Shrink at most until the labels reach the app's body text size (15px, ui/theme.ts size.body), so they read like
  // the page around them, and scroll sideways past that.
  const BODY_TEXT = 15;
  const fit = () => {
    const svg = root.querySelector("svg");
    const natural = svg?.viewBox?.baseVal?.width;
    if (!svg || !natural) return;
    const label = svg.querySelector(".nodeLabel, .edgeLabel, text");
    const font = (label && parseFloat(getComputedStyle(label).fontSize)) || 16;
    const room = root.clientWidth;
    const scale = Math.min(1, Math.max(Math.min(1, BODY_TEXT / font), room / natural));
    svg.removeAttribute("width");
    svg.style.setProperty("max-width", "none");
    svg.style.setProperty("width", `${Math.round(natural * scale)}px`);
    // a region that scrolls can be reached with the keyboard
    if (natural * scale > room + 1) root.setAttribute("tabindex", "0");
    else root.removeAttribute("tabindex");
    report();
  };
  window.addEventListener("resize", fit);

  // Grab and move: a middle-button drag pans the diagram, sideways inside it and up and down by asking the app to scroll
  // its page (this frame has no reach into the page, so it can only ask). The browser's middle-click autoscroll and paste
  // are held off while the drag lasts.
  let grab = null;
  root.addEventListener("pointerdown", (e) => {
    if (e.button !== 1) return;
    e.preventDefault();
    root.setPointerCapture(e.pointerId);
    // x in the frame's own coordinates (it does not move sideways); y on the screen, since the frame moves while the page scrolls
    grab = { id: e.pointerId, x: e.clientX, sy: e.screenY };
    document.body.classList.add("grabbing");
  });
  root.addEventListener("pointermove", (e) => {
    if (!grab || e.pointerId !== grab.id) return;
    const dx = e.clientX - grab.x, dy = e.screenY - grab.sy;
    grab.x = e.clientX;
    grab.sy = e.screenY;
    root.scrollLeft -= dx;
    if (dy) send({ event: "pan", dy: -dy });
  });
  const drop = (e) => {
    if (!grab || e.pointerId !== grab.id) return;
    grab = null;
    document.body.classList.remove("grabbing");
  };
  root.addEventListener("pointerup", drop);
  root.addEventListener("pointercancel", drop);
  root.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); });
  root.addEventListener("auxclick", (e) => { if (e.button === 1) e.preventDefault(); });

  let seq = 0;
  let last = "";
  async function draw(job) {
    if (!job || typeof job.source !== "string") return;
    const key = JSON.stringify(job);
    if (key === last) return;
    last = key;
    const n = ++seq;
    // the frame has no color-scheme (it would be painted opaque), so its scrollbar takes the app's colors from the job
    if (typeof job.scrollbar === "string" && /^#[0-9a-f]{3,8}$/i.test(job.scrollbar)) root.style.setProperty("scrollbar-color", `${job.scrollbar} transparent`);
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
      fit();
    } catch (e) {
      if (n !== seq) return;
      // Mermaid leaves its own error drawing in the body; the app shows the text and the reason instead.
      for (const el of document.querySelectorAll(`[id^="dmemr-diagram-"]`)) el.remove();
      root.textContent = "";
      sent = "";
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
