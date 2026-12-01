// A markdown editor wrapped around an existing <textarea>: toolbar, shortcuts, list continuation,
// Write / Preview / Split modes and a status line. The textarea stays in its form and stays the
// source of truth. Edits go through execCommand("insertText") so the native undo stack keeps working.
// Never writes style="" attributes or <style> elements (the hosted CSP is style-src 'self').
import { renderMarkdown } from "./markdown.js";
import {
  type State, type LineKind, minimalEdit, toggleWrap, toggleLinePrefix, continueList, indentLines,
  insertLink, pasteUrl, toggleCodeBlock, insertRule, stats,
} from "./mdedit-ops.js";

type Mode = "write" | "preview" | "split";
const MODE_KEY = "memr.mdeMode";
let uid = 0;

interface Btn { id: string; glyph: string; label: string; cls?: string; run: (s: State) => State }
const wrap = (b: string, a = b, ph = "text") => (s: State) => toggleWrap(s, b, a, ph);
const line = (k: LineKind) => (s: State) => toggleLinePrefix(s, k);
const GROUPS: Btn[][] = [
  [
    { id: "h1", glyph: "H1", label: "Heading 1", run: line("h1") },
    { id: "h2", glyph: "H2", label: "Heading 2", run: line("h2") },
    { id: "h3", glyph: "H3", label: "Heading 3", run: line("h3") },
  ],
  [
    { id: "bold", glyph: "B", label: "Bold (Ctrl+B)", cls: "b", run: wrap("**", "**", "bold text") },
    { id: "italic", glyph: "I", label: "Italic (Ctrl+I)", cls: "i", run: wrap("*", "*", "italic text") },
    { id: "strike", glyph: "S", label: "Strikethrough (Ctrl+Shift+X)", cls: "s", run: wrap("~~", "~~", "struck text") },
    { id: "code", glyph: "</>", label: "Inline code (Ctrl+E)", cls: "m", run: wrap("`", "`", "code") },
    { id: "codeblock", glyph: "{ }", label: "Code block", cls: "m", run: toggleCodeBlock },
  ],
  [
    { id: "link", glyph: "Link", label: "Link (Ctrl+K)", run: insertLink },
    { id: "wiki", glyph: "[[ ]]", label: "Wikilink to another entry", cls: "m", run: wrap("[[", "]]", "Title") },
  ],
  [
    { id: "bullet", glyph: "• List", label: "Bulleted list (Ctrl+Shift+8)", run: line("bullet") },
    { id: "number", glyph: "1. List", label: "Numbered list (Ctrl+Shift+7)", run: line("number") },
    { id: "task", glyph: "☐ Tasks", label: "Task list", run: line("task") },
    { id: "quote", glyph: "❝", label: "Quote", run: line("quote") },
    { id: "rule", glyph: "—", label: "Horizontal rule", run: insertRule },
  ],
];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function loadMode(): Mode {
  try { const m = localStorage.getItem(MODE_KEY); if (m === "write" || m === "preview" || m === "split") return m; } catch { /* storage may be blocked */ }
  return "write";
}

export function mountMdEditor(ta: HTMLTextAreaElement): { destroy(): void } {
  const id = `mde${++uid}`;
  const origParent = ta.parentNode!;
  const origNext = ta.nextSibling;
  const hadGrow = ta.classList.contains("grow");
  ta.classList.remove("grow");
  ta.classList.add("mde-input");

  // A <label> around the editor would forward clicks on its text to the first toolbar button, so
  // swap it for a plain field that names the textarea with aria-labelledby.
  const label = ta.closest("label");
  let field: HTMLElement;
  let swapped = false;
  if (label && label.parentNode && label.querySelectorAll("textarea").length === 1) {
    field = el("div", "mde-field");
    const cap = el("span", "mde-caption");
    cap.id = `${id}-cap`;
    for (const n of Array.from(label.childNodes)) if (n !== ta) cap.appendChild(n);
    field.appendChild(cap);
    ta.setAttribute("aria-labelledby", cap.id);
    label.parentNode.replaceChild(field, label);
    swapped = true;
  } else {
    field = el("div", "mde-field");
    origParent.insertBefore(field, ta);
  }

  const root = el("div", "mde");
  const bar = el("div", "mde-bar");
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Markdown formatting");
  const tools = el("div", "mde-tools");
  const buttons: HTMLButtonElement[] = [];
  for (const g of GROUPS) {
    const grp = el("div", "mde-group");
    grp.setAttribute("role", "group");
    for (const b of g) {
      const btn = el("button", `mde-btn ${b.cls ?? ""}`.trim(), b.glyph);
      btn.type = "button";
      btn.title = b.label;
      btn.setAttribute("aria-label", b.label.replace(/\s*\(.*\)$/, ""));
      btn.dataset.cmd = b.id;
      btn.tabIndex = buttons.length === 0 ? 0 : -1;
      buttons.push(btn);
      grp.appendChild(btn);
    }
    tools.appendChild(grp);
  }
  bar.appendChild(tools);

  const modes = el("div", "mde-modes");
  modes.setAttribute("role", "group");
  modes.setAttribute("aria-label", "Editor view");
  const modeBtns = new Map<Mode, HTMLButtonElement>();
  for (const [m, text] of [["write", "Write"], ["preview", "Preview"], ["split", "Split"]] as [Mode, string][]) {
    const b = el("button", "mde-mode", text);
    b.type = "button";
    b.dataset.mode = m;
    modeBtns.set(m, b);
    modes.appendChild(b);
  }
  bar.appendChild(modes);

  const panes = el("div", "mde-panes");
  const write = el("div", "mde-write");
  const preview = el("div", "mde-preview detail");
  preview.id = `${id}-preview`;
  preview.setAttribute("role", "region");
  preview.setAttribute("aria-label", "Preview");
  preview.tabIndex = 0;
  panes.append(write, preview);
  const status = el("div", "mde-status");
  const count = el("span", "mde-count");
  count.setAttribute("aria-live", "off");
  status.append(count, el("span", "mde-tip", "Markdown. [[Title]] links to another entry."));
  root.append(bar, panes, status);
  field.appendChild(root);
  write.appendChild(ta);

  let mode: Mode = loadMode();
  let raf = 0, timer = 0;

  const state = (): State => ({ value: ta.value, start: ta.selectionStart, end: ta.selectionEnd });

  function apply(next: State): void {
    const cur = ta.value;
    if (next.value !== cur) {
      const e = minimalEdit(cur, next.value);
      ta.focus();
      ta.setSelectionRange(e.from, e.to);
      let ok = false;
      try { ok = e.insert === "" ? document.execCommand("delete") : document.execCommand("insertText", false, e.insert); } catch { ok = false; }
      if (!ok || ta.value !== next.value) {
        ta.value = cur; // restore, then replace through setRangeText
        ta.setRangeText(e.insert, e.from, e.to, "end");
        ta.dispatchEvent(new Event("input", { bubbles: true }));
      }
    } else ta.focus();
    ta.setSelectionRange(next.start, next.end);
  }

  function resize(): void {
    if (ta.offsetParent === null) return;
    ta.style.setProperty("height", "auto");
    ta.style.setProperty("height", `${ta.scrollHeight + (ta.offsetHeight - ta.clientHeight)}px`);
  }

  function renderPreview(): void {
    if (mode === "write") return;
    const text = ta.value;
    if (!text.trim()) { preview.replaceChildren(el("p", "mde-empty", "Nothing to preview yet.")); return; }
    preview.innerHTML = renderMarkdown(text); // renderMarkdown sanitizes (marked + DOMPurify)
    for (const a of preview.querySelectorAll<HTMLAnchorElement>("a[href]")) {
      if (!a.getAttribute("href")!.startsWith("#")) { a.target = "_blank"; a.rel = "noopener noreferrer"; }
    }
  }

  function updateStatus(): void {
    const s = stats(ta.value);
    count.textContent = `${s.words} ${s.words === 1 ? "word" : "words"} · ${s.chars} ${s.chars === 1 ? "character" : "characters"}`;
  }

  function onInput(): void {
    resize();
    updateStatus();
    if (mode !== "write") { window.clearTimeout(timer); timer = window.setTimeout(renderPreview, 120); }
  }

  function setMode(m: Mode, persist = true): void {
    mode = m;
    root.dataset.mode = m;
    write.hidden = m === "preview";
    preview.hidden = m === "write";
    for (const [k, b] of modeBtns) b.setAttribute("aria-pressed", String(k === m));
    for (const b of buttons) b.disabled = m === "preview";
    if (persist) { try { localStorage.setItem(MODE_KEY, m); } catch { /* ignore */ } }
    renderPreview();
    resize();
  }

  const cmds = new Map(GROUPS.flat().map((b) => [b.id, b.run]));
  bar.addEventListener("mousedown", (e) => { if ((e.target as HTMLElement).closest(".mde-btn")) e.preventDefault(); });
  bar.addEventListener("click", (e) => {
    const t = (e.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (!t) return;
    if (t.dataset.mode) { setMode(t.dataset.mode as Mode); return; }
    const run = cmds.get(t.dataset.cmd ?? "");
    if (run) apply(run(state()));
  });
  // Toolbar pattern: one tab stop, arrows move between buttons.
  bar.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement;
    const i = buttons.indexOf(t as HTMLButtonElement);
    if (i < 0 || (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End")) return;
    const live = buttons.filter((b) => !b.disabled);
    let j = live.indexOf(t as HTMLButtonElement);
    if (e.key === "ArrowRight") j = (j + 1) % live.length;
    else if (e.key === "ArrowLeft") j = (j - 1 + live.length) % live.length;
    else j = e.key === "Home" ? 0 : live.length - 1;
    e.preventDefault();
    for (const b of buttons) b.tabIndex = -1;
    live[j]!.tabIndex = 0;
    live[j]!.focus();
  });

  ta.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    let run: ((s: State) => State | null) | undefined;
    if (mod && !e.altKey) {
      if (!e.shiftKey && k === "b") run = cmds.get("bold");
      else if (!e.shiftKey && k === "i") run = cmds.get("italic");
      else if (!e.shiftKey && k === "k") run = cmds.get("link");
      else if (!e.shiftKey && k === "e") run = cmds.get("code");
      else if (e.shiftKey && k === "x") run = cmds.get("strike");
      else if (e.shiftKey && e.code === "Digit7") run = cmds.get("number");
      else if (e.shiftKey && e.code === "Digit8") run = cmds.get("bullet");
    } else if (!mod && !e.altKey && e.key === "Enter" && !e.shiftKey) run = continueList;
    else if (!mod && !e.altKey && e.key === "Tab") run = (s) => indentLines(s, e.shiftKey);
    if (!run) return;
    const next = run(state());
    if (!next) return;
    e.preventDefault();
    apply(next);
  });

  ta.addEventListener("paste", (e) => {
    const text = e.clipboardData?.getData("text/plain");
    if (!text) return;
    const next = pasteUrl(state(), text);
    if (!next) return;
    e.preventDefault();
    apply(next);
  });

  // Hash links in the preview belong to the viewer (#event=...): never navigate from inside the editor.
  preview.addEventListener("click", (e) => {
    const a = (e.target as HTMLElement).closest("a");
    if (a && a.getAttribute("href")?.startsWith("#")) e.preventDefault();
  });

  ta.addEventListener("input", onInput);
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => resize()) : null;
  ro?.observe(write);
  setMode(mode, false);
  updateStatus();
  resize();

  return {
    destroy(): void {
      window.clearTimeout(timer);
      cancelAnimationFrame(raf);
      ro?.disconnect();
      ta.removeEventListener("input", onInput);
      ta.classList.remove("mde-input");
      if (hadGrow) ta.classList.add("grow");
      ta.removeAttribute("aria-labelledby");
      ta.style.removeProperty("height");
      if (swapped && label) {
        const cap = field.querySelector(".mde-caption");
        if (cap) while (cap.firstChild) label.appendChild(cap.firstChild);
        label.appendChild(ta);
        field.replaceWith(label);
      } else {
        origParent.insertBefore(ta, origNext);
        field.remove();
      }
    },
  };
}
