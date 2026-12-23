// Pure text transforms for the markdown editor (no DOM). Each takes a State (text plus
// selection) and returns the next State, or null when the key should keep its default meaning.
export interface State { value: string; start: number; end: number }

const mk = (value: string, start: number, end = start): State => ({ value, start, end });

function lineStart(v: string, i: number): number { return v.lastIndexOf("\n", i - 1) + 1; }
function lineEnd(v: string, i: number): number { const n = v.indexOf("\n", i); return n < 0 ? v.length : n; }

/** Common prefix/suffix diff, so the DOM layer can replace only what changed (keeps native undo useful). */
export function minimalEdit(a: string, b: string): { from: number; to: number; insert: string } {
  let s = 0;
  const max = Math.min(a.length, b.length);
  while (s < max && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  return { from: s, to: ea, insert: b.slice(s, eb) };
}

const isWordCh = (c: string | undefined) => !!c && /[\p{L}\p{N}_]/u.test(c);

/** Toggle an inline wrapper (bold, italic, code, link-ish) around the selection or the word at the cursor. */
export function toggleWrap(s: State, before: string, after = before, placeholder = "text"): State {
  const { value: v } = s;
  let { start, end } = s;
  if (start === end) {
    // Cursor inside a word: wrap the word. Inside existing wrappers: unwrap below.
    let a = start, b = end;
    while (a > 0 && isWordCh(v[a - 1])) a--;
    while (b < v.length && isWordCh(v[b])) b++;
    if (a !== b) { start = a; end = b; }
  }
  const sel = v.slice(start, end);
  const ambiguous = before === "*" && after === "*"; // italic must not mistake bold's ** for itself
  // Unwrap: markers inside the selection.
  const boldInside = ambiguous && sel.startsWith("**") && sel.endsWith("**");
  if (!boldInside && sel.length >= before.length + after.length && sel.startsWith(before) && sel.endsWith(after)) {
    const inner = sel.slice(before.length, sel.length - after.length);
    return mk(v.slice(0, start) + inner + v.slice(end), start, start + inner.length);
  }
  // Unwrap: markers just outside the selection.
  if (v.slice(start - before.length, start) === before && v.slice(end, end + after.length) === after) {
    const bc = v[start - before.length - 1], ac = v[end + after.length];
    if (!(ambiguous && (bc === "*" || ac === "*"))) {
      return mk(v.slice(0, start - before.length) + sel + v.slice(end + after.length), start - before.length, start - before.length + sel.length);
    }
  }
  if (!sel) {
    const ins = before + placeholder + after;
    return mk(v.slice(0, start) + ins + v.slice(end), start + before.length, start + before.length + placeholder.length);
  }
  return mk(v.slice(0, start) + before + sel + after + v.slice(end), start + before.length, start + before.length + sel.length);
}

export type LineKind = "bullet" | "number" | "task" | "quote" | "h1" | "h2" | "h3";
const MARKER = /^(\s*)(?:[-*+] \[[ xX]\] |[-*+] |\d+[.)] |>+ ?|#{1,6} )/;

function lineSpan(s: State): { a: number; b: number } {
  const a = lineStart(s.value, s.start);
  // A selection ending at a line start (after a trailing newline) does not include that line.
  const endAt = s.end > s.start && s.value[s.end - 1] === "\n" ? s.end - 1 : s.end;
  return { a, b: lineEnd(s.value, endAt) };
}

/** Toggle a line prefix (list, task, quote, heading) on every line of the selection. */
export function toggleLinePrefix(s: State, kind: LineKind): State {
  const { a, b } = lineSpan(s);
  const lines = s.value.slice(a, b).split("\n");
  const body = lines.filter((l) => l.trim() !== "");
  const has = (l: string): boolean => {
    switch (kind) {
      case "bullet": return /^\s*[-*+] (?!\[[ xX]\] )/.test(l);
      case "task": return /^\s*[-*+] \[[ xX]\] /.test(l);
      case "number": return /^\s*\d+[.)] /.test(l);
      case "quote": return /^\s*>/.test(l);
      default: return new RegExp(`^#{${kind[1]}} `).test(l);
    }
  };
  const off = body.length > 0 && body.every(has);
  let n = 0;
  const out = lines.map((l) => {
    if (l.trim() === "") return l;
    const m = MARKER.exec(l);
    const indent = m ? m[1]! : /^\s*/.exec(l)![0];
    const rest = l.slice(m ? m[0].length : indent.length);
    if (off) return kind[0] === "h" || kind === "quote" ? (kind === "quote" ? l.replace(/^(\s*)>+ ?/, "$1") : rest) : indent + rest;
    n++;
    switch (kind) {
      case "bullet": return `${indent}- ${rest}`;
      case "task": return `${indent}- [ ] ${rest}`;
      case "number": return `${indent}${n}. ${rest}`;
      case "quote": return /^\s*>/.test(l) ? l : `${indent}> ${rest}`;
      default: return `${"#".repeat(+kind[1]!)} ${rest.replace(/^\s+/, "")}`;
    }
  });
  const text = out.join("\n");
  const v = s.value.slice(0, a) + text + s.value.slice(b);
  if (s.start === s.end) {
    // Keep the caret on the same character of the line body.
    const delta = text.length - (b - a);
    return mk(v, Math.max(a, s.start + delta));
  }
  return mk(v, a, a + text.length);
}

function inFence(v: string, pos: number): boolean {
  const before = v.slice(0, lineStart(v, pos));
  return ((before.match(/^ {0,3}(```|~~~)/gm) ?? []).length % 2) === 1;
}

const ITEM = /^(\s*)([-*+]|\d+[.)])( \[[ xX]\])? /;
const QUOTE = /^(\s*(?:>\s?)+)/;

/** Enter: continue a list, task or quote; end it on an empty item. Null means plain Enter. */
export function continueList(s: State): State | null {
  if (s.start !== s.end) return null;
  const v = s.value, pos = s.start;
  if (inFence(v, pos)) return null;
  const ls = lineStart(v, pos), le = lineEnd(v, pos);
  const line = v.slice(ls, le);
  const col = pos - ls;
  const it = ITEM.exec(line);
  if (it) {
    if (col < it[0].length) return null;
    const content = line.slice(it[0].length);
    if (content.trim() === "") {
      // Empty item ends the list: an indented one steps out a level first.
      if (it[1]!.length > 0) {
        const ni = it[1]!.slice(Math.min(it[1]!.length, /^\d/.test(it[2]!) ? 3 : 2));
        const nl = ni + line.slice(it[1]!.length);
        return mk(v.slice(0, ls) + nl + v.slice(le), ls + nl.length);
      }
      return mk(v.slice(0, ls) + v.slice(le), ls);
    }
    const num = /^(\d+)([.)])$/.exec(it[2]!);
    const marker = num ? `${+num[1]! + 1}${num[2]}` : it[2]!;
    const ins = `\n${it[1]}${marker} ${it[3] ? "[ ] " : ""}`;
    return mk(v.slice(0, pos) + ins + v.slice(pos), pos + ins.length);
  }
  const q = QUOTE.exec(line);
  if (q) {
    if (col < q[0].length) return null;
    if (line.slice(q[0].length).trim() === "") return mk(v.slice(0, ls) + v.slice(le), ls);
    const ins = `\n${q[1]!.endsWith(" ") ? q[1] : q[1] + " "}`;
    return mk(v.slice(0, pos) + ins + v.slice(pos), pos + ins.length);
  }
  return null;
}

/** Tab / Shift+Tab on list or quote lines. Null when the selection isn't on list lines (Tab keeps moving focus). */
export function indentLines(s: State, outdent: boolean): State | null {
  const { a, b } = lineSpan(s);
  const lines = s.value.slice(a, b).split("\n");
  if (!lines.some((l) => ITEM.test(l))) return null;
  const out = lines.map((l) => {
    if (l.trim() === "") return l;
    const it = ITEM.exec(l);
    const w = it && /^\d/.test(it[2]!) ? 3 : 2;
    if (!outdent) return " ".repeat(w) + l;
    const lead = /^ */.exec(l)![0].length;
    return l.slice(Math.min(lead, w));
  });
  const text = out.join("\n");
  const v = s.value.slice(0, a) + text + s.value.slice(b);
  if (s.start === s.end) {
    const d = text.length - (b - a);
    return mk(v, Math.max(a, s.start + d));
  }
  return mk(v, a, a + text.length);
}

const URL_RE = /^(https?:\/\/|mailto:)\S+$/i;
export const isUrl = (t: string): boolean => URL_RE.test(t.trim());

/** Insert or wrap a link: [text](url), with the url (or the text) left selected for typing. */
export function insertLink(s: State): State {
  const { value: v, start, end } = s;
  const sel = v.slice(start, end);
  if (sel && isUrl(sel)) {
    const ins = `[link](${sel.trim()})`;
    return mk(v.slice(0, start) + ins + v.slice(end), start + 1, start + 5);
  }
  const text = sel || "link text";
  const ins = `[${text}](url)`;
  const urlAt = start + text.length + 3;
  return mk(v.slice(0, start) + ins + v.slice(end), urlAt, urlAt + 3);
}

/** Pasting a URL over selected text makes it a link. Null otherwise. */
export function pasteUrl(s: State, clip: string): State | null {
  const url = clip.trim();
  if (s.start === s.end || !isUrl(url)) return null;
  const sel = s.value.slice(s.start, s.end);
  if (sel.includes("\n") || isUrl(sel)) return null;
  const ins = `[${sel}](${url})`;
  return mk(s.value.slice(0, s.start) + ins + s.value.slice(s.end), s.start + ins.length);
}

/** Fenced code block around the selected lines (or an empty one); unwraps if already fenced. */
export function toggleCodeBlock(s: State): State {
  const v = s.value;
  const { a, b } = lineSpan(s);
  const text = v.slice(a, b);
  const m = /^```[^\n]*\n([\s\S]*?)\n?```$/.exec(text);
  if (m) return mk(v.slice(0, a) + m[1] + v.slice(b), a, a + m[1]!.length);
  if (s.start === s.end && text.trim() !== "") {
    // Collapsed caret on a text line: fence that line? Safer to insert an empty block below.
    const ins = "\n```\n\n```";
    const p = b + ins.length - 4;
    return mk(v.slice(0, b) + ins + v.slice(b), p);
  }
  const ins = "```\n" + text + "\n```";
  const caret = text ? undefined : a + 4;
  return mk(v.slice(0, a) + ins + v.slice(b), caret ?? a + 4, caret ?? a + 4 + text.length);
}

/** Horizontal rule on its own paragraph after the current line. */
export function insertRule(s: State): State {
  const v = s.value;
  const le = lineEnd(v, s.end);
  const cur = v.slice(lineStart(v, s.end), le);
  const ins = (cur.trim() === "" ? "" : "\n\n") + "---\n\n";
  const at = cur.trim() === "" ? lineStart(v, s.end) : le;
  const rest = v.slice(at).replace(/^\n/, "");
  const nv = v.slice(0, at) + ins + rest;
  return mk(nv, at + ins.length);
}

export function stats(text: string): { words: number; chars: number } {
  const t = text.trim();
  return { words: t ? t.split(/\s+/).length : 0, chars: text.length };
}

/** The [[link being typed at the cursor: what follows the brackets so far, or null when the cursor is not in one. */
export function openLink(s: State): string | null {
  if (s.start !== s.end) return null;
  const m = /\[\[([^[\]|#\n]*)$/.exec(s.value.slice(0, s.start));
  return m ? m[1] : null;
}
/** Finish that link: [[Title]], or [[id|Title]] when the title has characters a link cannot hold. The cursor goes after it. */
export function closeLink(s: State, title: string, id: string): State {
  const typed = openLink(s);
  if (typed === null) return s;
  const from = s.start - typed.length;
  const inner = /[[\]|#\n]/.test(title) ? `${id}|${title.replace(/[[\]|\n]/g, " ").replace(/ +/g, " ").trim()}` : title;
  // the rest of a link already there (the toolbar puts both pairs of brackets in) is replaced with it
  const rest = /^[^[\]\n]*\]\]/.exec(s.value.slice(s.start))?.[0].length ?? 0;
  return mk(`${s.value.slice(0, from)}${inner}]]${s.value.slice(s.start + rest)}`, from + inner.length + 2);
}
