// Date fields that take YYYY, YYYY-MM or YYYY-MM-DD. Phones' number pads have no
// dash, so dashes go in as you type digits ("20070615" → "2007-06-15"), and a
// calendar button opens the native date picker for a full day. A year or month
// alone is still typed, since a calendar can't say "just 2007".
import { escapeHtml } from "./markdown.js";

export function dateFieldHtml(name: string, value: string | null | undefined, disabled = false): string {
  const off = disabled ? " disabled" : "";
  return `<span class="date-field">
    <input name="${name}" inputmode="numeric" autocomplete="off" placeholder="YYYY-MM-DD" value="${escapeHtml(value ?? "")}"${off}>
    <span class="date-pick" title="Pick a day">
      <span aria-hidden="true">Pick</span>
      <input type="date" tabindex="-1" aria-label="Pick a day"${off}>
    </span>
  </span>`;
}

/** Digits typed so far, laid out as a date: 2007, 2007-0, 2007-06-1. */
export function formatDigits(text: string): string {
  const d = text.replace(/\D/g, "").slice(0, 8);
  if (d.length <= 4) return d;
  if (d.length <= 6) return `${d.slice(0, 4)}-${d.slice(4)}`;
  return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`;
}

/** Wire every date field in a form. */
export function wireDateFields(root: HTMLElement) {
  for (const wrap of root.querySelectorAll<HTMLElement>(".date-field")) {
    const text = wrap.querySelector<HTMLInputElement>("input:not([type=date])")!;
    const pick = wrap.querySelector<HTMLInputElement>("input[type=date]")!;
    text.addEventListener("input", () => {
      // Only reformat while typing at the end, so editing in the middle isn't fought.
      if (text.selectionStart !== text.value.length) return;
      const next = formatDigits(text.value);
      if (next !== text.value) text.value = next;
    });
    const sync = () => {
      // Open the calendar on the current date, padded to a day.
      const v = text.value;
      pick.value = /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : /^\d{4}-\d{2}$/.test(v) ? `${v}-01` : /^\d{4}$/.test(v) ? `${v}-01-01` : "";
    };
    pick.addEventListener("pointerdown", sync);
    pick.addEventListener("focus", sync);
    pick.addEventListener("click", () => {
      // Desktop browsers only open the calendar from their own icon; ask for it.
      try { pick.showPicker?.(); } catch { /* not allowed here; the native control still works */ }
    });
    pick.addEventListener("change", () => {
      if (!pick.value) return;
      text.value = pick.value;
      text.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
}

/** Turn a date field on or off (for "Still going"), clearing it when off. */
export function setDateFieldDisabled(text: HTMLInputElement, disabled: boolean) {
  text.disabled = disabled;
  const pick = text.closest(".date-field")?.querySelector<HTMLInputElement>("input[type=date]");
  if (pick) pick.disabled = disabled;
  if (disabled) text.value = "";
}
