// Mermaid diagrams in page markdown: a ```mermaid block is drawn as SVG by public/diagram.html (vendored Mermaid), shown in a
// sandboxed frame on the web (ui/Diagram.tsx) and in a web view on a phone (ui/Diagram.native.tsx). This file is the pure
// part, so plain node can test it: which blocks are diagrams, the job sent to the page, and reading its answers.
import type { Theme } from "../ui/theme";

/** Whether a fenced block's info string names a Mermaid diagram (```mermaid, any case, extra words ignored). */
export const isDiagram = (lang: string | undefined): boolean => (lang ?? "").trim().split(/\s+/)[0]?.toLowerCase() === "mermaid";

/** What the diagram page draws: the diagram's text and memr's colors (the style guide's tokens) for Mermaid's base theme. */
export interface DiagramJob {
  source: string;
  dark: boolean;
  /** The sideways scrollbar's thumb (a wide diagram scrolls); its track stays transparent. */
  scrollbar: string;
  fontFamily: string;
  themeVariables: Record<string, string>;
}

export const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';

export function diagramJob(source: string, t: Theme): DiagramJob {
  return {
    source,
    dark: t.dark,
    scrollbar: t.axis,
    fontFamily: FONT,
    themeVariables: {
      fontFamily: FONT,
      fontSize: "15px",
      background: t.page,
      textColor: t.ink,
      // shapes: accent-soft fill with an accent edge, like a selected row; lines and arrows in the secondary ink
      primaryColor: t.accentSoft,
      primaryTextColor: t.ink,
      primaryBorderColor: t.accent,
      mainBkg: t.accentSoft,
      nodeBorder: t.accent,
      secondaryColor: t.pageAlt,
      secondaryTextColor: t.ink,
      secondaryBorderColor: t.axis,
      tertiaryColor: t.surface,
      tertiaryTextColor: t.ink,
      tertiaryBorderColor: t.grid,
      lineColor: t.ink2,
      edgeLabelBackground: t.page,
      clusterBkg: t.pageAlt,
      clusterBorder: t.grid,
      titleColor: t.ink,
      noteBkgColor: t.notice,
      noteTextColor: t.ink,
      noteBorderColor: t.axis,
      actorBkg: t.accentSoft,
      actorBorder: t.accent,
      actorTextColor: t.ink,
      actorLineColor: t.axis,
      signalColor: t.ink2,
      signalTextColor: t.ink,
      labelBoxBkgColor: t.pageAlt,
      labelBoxBorderColor: t.axis,
      labelTextColor: t.ink,
      errorBkgColor: t.notice,
      errorTextColor: t.danger,
    },
  };
}

/** What the diagram page said, or null for anything else (another frame's message, a malformed one). */
export type DiagramAnswer =
  | { event: "ready" }
  /** height: the frame's height; width: the diagram's full-size width (0 when unknown), to widen the frame where there is room */
  | { event: "size"; height: number; width: number }
  /** a middle-button drag asks the page to scroll by dy */
  | { event: "pan"; dy: number }
  | { event: "error"; message: string };

export function readAnswer(data: unknown): DiagramAnswer | null {
  let d = data;
  if (typeof d === "string") { try { d = JSON.parse(d); } catch { return null; } }
  if (!d || typeof d !== "object") return null;
  const m = d as { type?: unknown; event?: unknown; height?: unknown; width?: unknown; dy?: unknown; message?: unknown };
  if (m.type !== "memr-diagram") return null;
  if (m.event === "ready") return { event: "ready" };
  if (m.event === "size" && typeof m.height === "number" && Number.isFinite(m.height) && m.height >= 0) {
    const width = typeof m.width === "number" && Number.isFinite(m.width) && m.width > 0 ? Math.min(Math.ceil(m.width), 20000) : 0;
    return { event: "size", height: Math.min(Math.ceil(m.height), 20000), width };
  }
  if (m.event === "pan" && typeof m.dy === "number" && Number.isFinite(m.dy)) return { event: "pan", dy: Math.max(-2000, Math.min(2000, m.dy)) };
  if (m.event === "error") return { event: "error", message: typeof m.message === "string" ? m.message.slice(0, 300) : "" };
  return null;
}
