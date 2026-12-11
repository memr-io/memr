// Getting around by keyboard: Ctrl+K (Cmd+K on a Mac) or "/" jumps to the search box, which finds any page, to-do or event by
// name as you type; the up and down arrows move between the rows of a list (Enter opens one, as it is a button).

/** What the arrows move between: the titles of the lists, the sidebar, the event list and the panel. */
const ROWS = ".note-title, .side-link, .row, .feed-item";
const LISTS = "#tasks, #pages-nav, #feed, #panel-body";

const typing = (el: Element | null) => !!el?.closest("input, select, textarea, [contenteditable]");

export function wireKeyboard(o: { search: () => void }): void {
  document.addEventListener("keydown", (ev) => {
    if (ev.defaultPrevented || ev.altKey || ev.shiftKey || document.querySelector("dialog[open]")) return;
    const at = document.activeElement, mod = ev.ctrlKey || ev.metaKey;
    if (mod ? ev.key.toLowerCase() === "k" && !(ev.ctrlKey && ev.metaKey) : ev.key === "/" && !typing(at)) {
      // a note's editor has its own Ctrl+K (a link), which prevents the default
      ev.preventDefault();
      o.search();
    } else if (!mod && (ev.key === "ArrowDown" || ev.key === "ArrowUp") && at?.matches(ROWS)) {
      const rows = [...(at.closest(LISTS)?.querySelectorAll<HTMLElement>(ROWS) ?? [])].filter((r) => r.getClientRects().length); // not the folded ones
      const next = rows[rows.indexOf(at as HTMLElement) + (ev.key === "ArrowDown" ? 1 : -1)];
      if (!rows.includes(at as HTMLElement)) return;
      ev.preventDefault();
      next?.focus();
    }
  });
}

/** Where the focus is among the rows under `root`, as a function that puts it back once `root` has been drawn again. */
export function keepFocus(root: HTMLElement): () => void {
  const el = document.activeElement as HTMLElement | null;
  if (!el || !root.contains(el) || !el.matches(ROWS)) return () => {};
  const key = (r: HTMLElement) => r.dataset.entity ?? r.dataset.event ?? r.dataset.id;
  const was = key(el);
  // the same entry can be listed twice on a page: the same one of them
  const same = () => [...root.querySelectorAll<HTMLElement>(ROWS)].filter((r) => was !== undefined && key(r) === was);
  const nth = same().indexOf(el);
  return () => { const now = same(); (now[nth] ?? now[0])?.focus({ preventScroll: true }); };
}
