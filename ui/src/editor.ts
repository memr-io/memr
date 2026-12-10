// The event editor: correct an event, fill it in, or add a new one. Edits by a
// person apply at once (the service records who made them and adds them to the
// event's sources); there's no review step for your own changes.
import { caps } from "./host.js";
import { api, ApiError, withStatus, type EntityDetail, type EntitySummary, type EventDetail, type EventInput } from "./api.js";
import { laneOptions } from "./lanes.js";
import { escapeHtml } from "./markdown.js";
import { mountMdEditor } from "./mdeditor.js";
import { PICTURE_MIMES, preparePicture } from "./picture.js";
import { dateFieldHtml, setDateFieldDisabled, wireDateFields } from "./datefield.js";

const IMPORTANCE: [number, string][] = [
  [10, "10 · defines a life"], [9, "9 · life chapter"], [8, "8 · major milestone"], [7, "7 · milestone"],
  [6, "6 · notable"], [5, "5 · notable"], [4, "4 · detail"], [3, "3 · detail"], [2, "2 · trivia"], [1, "1 · trivia"],
];
const KINDS: [string, string][] = [["place", "Place"], ["person", "Person"], ["org", "Org"]];
const DATE = /^\d{4}(-\d{2}(-\d{2})?)?$/;

interface DraftLink { entity_id: string | null; role: string; name: string }

export interface EditorContext {
  openPanel(html: string): void;
  status(text: string, error?: boolean): void;
  /** After a save: reload the timeline and show the event. */
  saved(id: string, message: string): Promise<void>;
  cancel(id: string | null): void;
  /** After an entity save: reload and show the entity. */
  savedEntity(id: string, message: string): Promise<void>;
  cancelEntity(id: string): void;
  /** An event was removed: refresh and close its panel. */
  removed(message: string): Promise<void>;
}

let entityCache: EntitySummary[] | null = null;
/** Set by the app: the active namespace is shared, so an entry can be kept private to its author. */
let canPrivate = false;
export function setCanPrivate(v: boolean) { canPrivate = v; }
const privateField = (on: boolean | undefined) => canPrivate
  ? `<label class="check"><input type="checkbox" name="private"${on ? " checked" : ""}> Private <span class="hint">only you can see it, even in a shared namespace</span></label>` : "";

/** Forget the cached people and places (something changed, so the link picker must ask again). */
export function resetEntityCache() {
  entityCache = null;
}
async function entities(): Promise<EntitySummary[]> {
  entityCache ??= await api.entities();
  return entityCache;
}

function spanRowHtml(r: { start: string; end: string }, i: number, n: number, ongoing: boolean): string {
  return `<div class="pair dates span-row">
    <label>${n > 1 ? `Span ${i + 1} start` : "Start"} ${dateFieldHtml("start", r.start)}</label>
    <label>${n > 1 ? `Span ${i + 1} end` : "End"} ${dateFieldHtml("end", ongoing ? "" : r.end, ongoing)}</label>
    ${n > 1 ? `<button type="button" class="secondary" data-ed="remove-span" data-i="${i}" aria-label="Remove span ${i + 1}">Remove</button>` : ""}
  </div>`;
}

const options = (list: [string | number, string][], selected: unknown) =>
  list.map(([v, label]) => `<option value="${v}"${String(v) === String(selected) ? " selected" : ""}>${escapeHtml(label)}</option>`).join("");

/**
 * Open the editor. With an event, edits it; without, adds a new one, starting
 * from `defaults` (e.g. a parent and lane when adding something inside an event).
 */
export async function openEditor(ctx: EditorContext, event: EventDetail | null, defaults: Partial<EventInput> = {}) {
  let all: EntitySummary[];
  try {
    all = await entities();
  } catch (e) {
    ctx.status(`Couldn't load people and places: ${(e as Error).message}`, true);
    return;
  }
  const e: Partial<EventDetail> = event ?? { lane: "life", importance: 5, confidence: "confirmed", visibility: "private", ...defaults } as Partial<EventDetail>;
  const spanRows: { start: string; end: string }[] = e.spans?.length
    ? e.spans.map((s) => ({ start: s.start, end: s.end ?? "" }))
    : [{ start: e.start ?? "", end: e.end ?? "" }];
  let links: DraftLink[] = (event?.links ?? []).map((l) => ({ entity_id: l.entity_id, role: l.role, name: l.name }));

  ctx.openPanel(`
    <form id="editor" class="editor" novalidate>
      <h2>${event ? "Edit event" : "New event"}</h2>
      ${event ? "" : `<p class="meta">Added straight to the timeline, with you as the source.${defaults.parent_id ? " It goes inside the event you came from." : ""}</p>`}
      <label>Title <input name="title" required value="${escapeHtml(e.title ?? "")}"></label>
      <div class="pair">
        <label>Lane <select name="lane">${options(laneOptions(e.lane), e.lane)}</select></label>
        <label>Importance <select name="importance">${options(IMPORTANCE, e.importance ?? 5)}</select></label>
      </div>
      <div id="ed-spans">${spanRows.map((r, i) => spanRowHtml(r, i, spanRows.length, Boolean(e.ongoing) && i === spanRows.length - 1)).join("")}</div>
      <p class="hint">Digits only: 2007, 200706 or 20070615, as precise as you know. Leave End empty for a single moment.</p>
      <p class="span-actions"><button type="button" class="secondary" data-ed="add-span">Add another span</button> <span class="hint">for something that stopped and started again; the time in between is drawn dotted</span></p>
      <label class="check"><input type="checkbox" name="ongoing"${e.ongoing ? " checked" : ""}> Still going</label>
      <label>Summary <textarea name="summary" rows="2" class="grow">${escapeHtml(e.summary ?? "")}</textarea></label>
      <label>Detail <span class="hint">markdown</span><textarea name="detail" rows="8" class="grow">${escapeHtml(e.detail ?? "")}</textarea></label>
      ${!event && caps().pictures ? `<label>Picture <span class="hint">optional; one picture, shrunk if it is big</span><input type="file" name="picture" accept="${PICTURE_MIMES.join(",")}"></label>` : ""}

      <fieldset>
        <legend>People, places, orgs</legend>
        <ul class="links" id="ed-links"></ul>
        <div class="add-link">
          <select id="ed-kind" aria-label="Kind of new entry">${options(KINDS, "place")}</select>
          <div class="combo">
            <input id="ed-name" role="combobox" aria-expanded="false" aria-controls="ed-suggest" placeholder="Search people, places, orgs" aria-label="Search" autocomplete="off">
            <ul id="ed-suggest" class="suggest" role="listbox" hidden></ul>
          </div>
          <button type="button" data-ed="add-link">Add</button>
        </div>
        <p class="hint">Pick from the list so it links to the right one. "Create new" adds one that isn't there yet.</p>
      </fieldset>

      <details class="more-fields">
        <summary>More options <span class="hint">confidence, visibility, source${event ? ", remove" : ""}</span></summary>
      <div class="pair">
        <label>Confidence <select name="confidence">${options([["confirmed", "Confirmed"], ["inferred", "Inferred"], ["unknown", "Unknown"]], e.confidence)}</select></label>
        <label>Visibility <select name="visibility">${options([["private", "Private"], ["family", "Family"], ["public", "Public"]], e.visibility)}</select></label>
      </div>
      <label class="check"><input type="checkbox" name="sensitive"${e.sensitive ? " checked" : ""}> Sensitive</label>
      ${privateField((e as { private?: boolean }).private)}
      <label>Source <input name="source" value="${escapeHtml(e.source ?? "")}" placeholder="${event ? "" : "from you, if left empty"}"></label>
      ${event ? '<p class="hint">Leave it as it is and you\'re added to the sources.</p>' : ""}
      ${event ? '<p><button type="button" class="secondary danger" data-ed="remove">Remove this event…</button></p>' : ""}
      </details>

      <div class="problems" role="alert" hidden></div>
      <p class="buttons">
        <button type="submit" class="primary">${event ? "Save" : "Add to timeline"}</button>
        <button type="button" class="secondary" data-ed="cancel">Cancel</button>
      </p>
    </form>`);

  const form = document.getElementById("editor") as HTMLFormElement;

  mountMdEditor(form.elements.namedItem("detail") as HTMLTextAreaElement); // before the autoGrow pass: it drops the grow class
  const autoGrow = (t: HTMLTextAreaElement) => { t.style.height = "auto"; t.style.height = `${t.scrollHeight + 2}px`; };
  form.querySelectorAll<HTMLTextAreaElement>("textarea.grow").forEach((t) => { autoGrow(t); t.addEventListener("input", () => autoGrow(t)); });
  const field = <T extends HTMLElement = HTMLInputElement>(name: string) => form.elements.namedItem(name) as unknown as T;
  const kind = document.getElementById("ed-kind") as HTMLSelectElement;
  const nameInput = document.getElementById("ed-name") as HTMLInputElement;
  const problems = form.querySelector(".problems") as HTMLElement;

  const renderLinks = () => {
    (document.getElementById("ed-links") as HTMLElement).innerHTML = links.length
      ? links.map((l, i) => `<li><span class="link static"><span class="role">${escapeHtml(l.role)}</span> ${escapeHtml(l.name)}${l.entity_id ? "" : ' <span class="new">new</span>'}
          <button type="button" class="unlink" data-ed="unlink" data-i="${i}" aria-label="Remove ${escapeHtml(l.name)}">×</button></span></li>`).join("")
      : '<li class="meta">None yet.</li>';
  };
  renderLinks();

  const showProblems = (list: string[]) => {
    problems.hidden = !list.length;
    problems.innerHTML = list.length ? `<ul>${list.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>` : "";
    if (list.length) problems.scrollIntoView({ block: "nearest" });
  };

  const hasLink = (l: DraftLink) => links.some((x) => x.role === l.role && (l.entity_id ? x.entity_id === l.entity_id : !x.entity_id && x.name.toLowerCase() === l.name.toLowerCase()));
  const pushLink = (l: DraftLink) => {
    if (!hasLink(l)) links.push(l);
    nameInput.value = "";
    closeSuggest();
    renderLinks();
    nameInput.focus();
  };

  // Autocomplete: ranks by prefix, word prefix, substring, then letters in order.
  type Suggestion = { ent: EntitySummary } | { create: string };
  let shown: Suggestion[] = [];
  let active = 0;
  const suggestBox = document.getElementById("ed-suggest") as HTMLElement;
  const score = (name: string, q: string): number => {
    const n = name.toLowerCase();
    if (n === q) return 0;
    if (n.startsWith(q)) return 1;
    if (n.split(/[\s,.\-/()]+/).some((w) => w.startsWith(q))) return 2;
    if (n.includes(q)) return 3;
    let i = 0;
    for (const c of n) if (c === q[i] && ++i === q.length) return 4;
    return -1;
  };
  const closeSuggest = () => { suggestBox.hidden = true; nameInput.setAttribute("aria-expanded", "false"); shown = []; };
  const renderSuggest = () => {
    const q = nameInput.value.trim().toLowerCase();
    if (!q) return closeSuggest();
    const picked = new Set(links.filter((l) => l.entity_id).map((l) => `${l.role}:${l.entity_id}`));
    const hits = all.map((ent) => ({ ent, s: score(ent.name, q) })).filter((h) => h.s >= 0 && !picked.has(`${h.ent.kind}:${h.ent.id}`))
      .sort((a, b) => a.s - b.s || a.ent.name.localeCompare(b.ent.name)).slice(0, 8);
    shown = [...hits.map((h): Suggestion => ({ ent: h.ent })), { create: nameInput.value.trim() }];
    active = Math.min(active, shown.length - 1);
    suggestBox.innerHTML = shown.map((x, i) => "ent" in x
      ? `<li role="option" data-i="${i}" class="${i === active ? "active" : ""}"><span class="kind">${escapeHtml(x.ent.kind)}</span> ${escapeHtml(x.ent.name)}${x.ent.subkind ? ` <span class="sub">${escapeHtml(x.ent.subkind)}</span>` : ""}</li>`
      : `<li role="option" data-i="${i}" class="create${i === active ? " active" : ""}">Create new ${escapeHtml(kind.value)} “${escapeHtml(x.create)}”</li>`).join("");
    suggestBox.hidden = false;
    nameInput.setAttribute("aria-expanded", "true");
  };
  const choose = (x: Suggestion) => pushLink("ent" in x
    ? { entity_id: x.ent.id, role: x.ent.kind, name: x.ent.name }
    : { entity_id: null, role: kind.value, name: x.create });
  const addLink = () => {
    const name = nameInput.value.trim();
    if (!name) return;
    // The Add button: an exact name match links to it; otherwise create new, as clicked.
    const exact = all.filter((x) => x.name.toLowerCase() === name.toLowerCase());
    const same = exact.filter((x) => x.kind === kind.value);
    const hit = same.length === 1 ? same[0] : exact.length === 1 ? exact[0] : null;
    choose(hit ? { ent: hit } : { create: name });
  };

  nameInput.addEventListener("input", () => { active = 0; renderSuggest(); });
  kind.addEventListener("change", renderSuggest);
  nameInput.addEventListener("blur", () => setTimeout(closeSuggest, 150));
  suggestBox.addEventListener("mousedown", (ev) => {
    ev.preventDefault();
    const li = (ev.target as HTMLElement).closest<HTMLElement>("li[data-i]");
    if (li) choose(shown[Number(li.dataset.i)]);
  });
  nameInput.addEventListener("keydown", (ev) => {
    const open = !suggestBox.hidden && shown.length > 0;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      if (!open) return renderSuggest();
      ev.preventDefault();
      active = (active + (ev.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length;
      renderSuggest();
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      if (open) choose(shown[active]);
      else addLink();
    } else if (ev.key === "Escape" && open) {
      ev.stopPropagation();
      closeSuggest();
    }
  });
  wireDateFields(form);
  const spanBox = document.getElementById("ed-spans") as HTMLElement;
  const rowEnds = () => [...spanBox.querySelectorAll<HTMLInputElement>('.span-row input[name="end"]')];
  // "Still going" belongs to the last span: only its End is switched off.
  const syncOngoing = () => {
    const ends = rowEnds();
    ends.forEach((el, i) => setDateFieldDisabled(el, field("ongoing").checked && i === ends.length - 1));
  };
  field("ongoing").addEventListener("change", syncOngoing);
  const redrawSpans = (rows: { start: string; end: string }[], ongoing: boolean) => {
    spanBox.innerHTML = rows.map((r, i) => spanRowHtml(r, i, rows.length, ongoing && i === rows.length - 1)).join("");
    wireDateFields(spanBox);
  };
  const readRows = () => [...spanBox.querySelectorAll<HTMLElement>(".span-row")].map((row) => ({
    start: row.querySelector<HTMLInputElement>('input[name="start"]')!.value.trim(),
    end: row.querySelector<HTMLInputElement>('input[name="end"]')!.value.trim(),
  }));

  form.addEventListener("click", (ev) => {
    const el = (ev.target as HTMLElement).closest<HTMLButtonElement>("button[data-ed]");
    if (!el) return;
    const what = el.dataset.ed;
    if (what === "add-span") {
      // A new span comes after the last one, so the one before it needs an end: not "still going" any more.
      const rows = [...readRows(), { start: "", end: "" }];
      field("ongoing").checked = false;
      redrawSpans(rows, false);
      spanBox.querySelectorAll<HTMLInputElement>('.span-row:last-child input[name="start"]')[0]?.focus();
    } else if (what === "remove-span") {
      const rows = readRows();
      rows.splice(Number(el.dataset.i), 1);
      redrawSpans(rows, field("ongoing").checked);
    } else if (what === "add-link") addLink();
    else if (what === "unlink") {
      links.splice(Number(el.dataset.i), 1);
      renderLinks();
    } else if (what === "cancel") ctx.cancel(event?.id ?? null);
    else if (what === "remove" && event) void remove(event);
  });

  async function remove(ev: EventDetail) {
    if (!confirm(`Remove “${ev.title}” from the timeline? You can undo it from Recent changes.`)) return;
    try {
      await api.removeEvent(ev.id);
      await ctx.removed("Removed. Undo it from Recent changes.");
    } catch (err) {
      showProblems(err instanceof ApiError ? err.problems : [(err as Error).message]);
    }
  }

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void save();
  });

  async function save() {
    const text = (name: string) => field<HTMLInputElement | HTMLTextAreaElement>(name).value.trim();
    const ongoing = field("ongoing").checked;
    const rows = readRows();
    if (ongoing) rows[rows.length - 1].end = "";
    const first = rows[0], last = rows[rows.length - 1];
    const draft = {
      title: text("title"),
      lane: text("lane"),
      importance: Number(text("importance")),
      start: first.start || null,
      end: ongoing ? null : last.end || null,
      ongoing,
      // Two or more spans: the pieces (start and end above are their outer edges). One: back to a plain start and end.
      ...(rows.length > 1 || event?.spans ? { spans: rows.length > 1 ? rows.map((r) => ({ start: r.start, end: r.end || null })) : null } : {}),
      summary: text("summary"),
      detail: field<HTMLTextAreaElement>("detail").value.replace(/\s+$/, ""),
      confidence: text("confidence"),
      visibility: text("visibility"),
      sensitive: field("sensitive").checked,
      ...(canPrivate ? { private: field("private").checked } : {}),
      source: text("source"),
    };
    const local: string[] = [];
    if (!draft.title) local.push("A title is needed.");
    for (const k of ["start", "end"] as const) {
      if (draft[k] && !DATE.test(draft[k]!)) local.push(`${k === "start" ? "Start" : "End"} should be YYYY, YYYY-MM or YYYY-MM-DD.`);
    }
    if (draft.end && !draft.start) local.push("An end date needs a start date (a year is enough).");
    if (rows.length > 1) {
      rows.forEach((r, i) => {
        if (!r.start) local.push(`Span ${i + 1} needs a start date.`);
        else if (!DATE.test(r.start)) local.push(`Span ${i + 1}: start should be YYYY, YYYY-MM or YYYY-MM-DD.`);
        if (r.end && !DATE.test(r.end)) local.push(`Span ${i + 1}: end should be YYYY, YYYY-MM or YYYY-MM-DD.`);
        if (!r.end && !(ongoing && i === rows.length - 1)) local.push(`Span ${i + 1} needs an end date (only the last can be still going).`);
      });
    }
    if (local.length) return showProblems(local);

    const button = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
    button.disabled = true;
    try {
      // A picture chosen for a new event is checked and shrunk first, so a bad file stops the save before anything is added.
      const chosen = !event && caps().pictures ? form.querySelector<HTMLInputElement>("input[name=picture]")?.files?.[0] : undefined;
      const picture = chosen ? await preparePicture(chosen) : null;
      // New people, places and orgs first, so the links can point at them.
      for (const l of links) {
        if (l.entity_id) continue;
        l.entity_id = (await api.addEntity({ kind: l.role, name: l.name })).id;
        entityCache = null;
      }
      const finalLinks = links.map((l) => ({ entity_id: l.entity_id!, role: l.role as "place" | "person" | "org" }));
      if (event) {
        const changes = diff(event, { ...draft, links: finalLinks });
        if (!Object.keys(changes).length) {
          ctx.status("No changes");
          ctx.cancel(event.id);
          return;
        }
        await api.editEvent(event.id, changes);
        await ctx.saved(event.id, "Saved");
      } else {
        const { source, ...rest } = draft;
        const { id } = await api.addEvent({ ...rest, ...(source ? { source } : {}), links: finalLinks,
          ...(defaults.parent_id ? { parent_id: defaults.parent_id } : {}) } as Partial<EventInput>);
        let note = "Added";
        if (picture) {
          try { await api.setPicture(id, picture); }
          catch (err) { note = `Added, but the picture was not saved: ${err instanceof ApiError ? err.problems.join("; ") : (err as Error).message}`; }
        }
        await ctx.saved(id, note);
      }
    } catch (err) {
      showProblems(err instanceof ApiError ? err.problems : [(err as Error).message]);
      renderLinks();
    } finally {
      button.disabled = false;
    }
  }
}

/** Only the fields that changed, so an edit doesn't touch the rest. */
const spanKey = (s: { start: string; end: string | null }[] | null | undefined) => (s ?? []).map((x) => `${x.start}~${x.end ?? ""}`).join("|");

function diff(before: EventDetail, after: Record<string, unknown>): Partial<EventInput> {
  const linkKey = (ls: { entity_id: string; role: string }[]) => ls.map((l) => `${l.role}:${l.entity_id}`).sort().join("|");
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(after)) {
    const was = (before as unknown as Record<string, unknown>)[k];
    if (k === "spans") {
      if (spanKey(v as never) !== spanKey(before.spans)) out.spans = v;
    } else if ((k === "start" || k === "end" || k === "ongoing") && (after.spans || before.spans)) {
      // With two or more spans the dates travel in the list. Going back to one, they are sent whole.
      if (!after.spans) out[k] = v;
    } else if (k === "links") {
      if (linkKey(v as never) !== linkKey(before.links)) out.links = v;
    } else if (k === "source") {
      if (v && v !== before.source) out.source = v;
    } else if ((was ?? "") !== (v ?? "") && !(was === null && v === "")) {
      out[k] = v;
    }
  }
  return out as Partial<EventInput>;
}

const SUBKIND_HINT: Record<string, string> = {
  place: "e.g. city, neighborhood, venue",
  person: "e.g. family, friend, bandmate",
  org: "e.g. job, school, band",
};

/** Edit a person, place or org: its name, kind of thing, write-up and source. */
export async function openEntityEditor(ctx: EditorContext, en: EntityDetail) {
  // People, places and orgs have a "type"; the other kinds (to-dos, memories, projects...) have tags, and to-dos a status and due date.
  const isNote = !["person", "place", "org"].includes(en.kind);
  const meta = (en.meta ?? {}) as { tags?: string[]; status?: string; due?: string; assignee?: string };
  // To-dos can wait on other to-dos: offer the open ones, plus anything it already waits on.
  let blockerOptions: { id: string; name: string }[] = [];
  if (en.kind === "todo") {
    const open = await api.notes("todo", "open,in_progress").catch(() => []);
    const have = new Map((en.blockers ?? []).map((b) => [b.id, b.name]));
    blockerOptions = [...open.map((n) => ({ id: n.id, name: n.name })), ...[...have].filter(([id]) => !open.some((n) => n.id === id)).map(([id, name]) => ({ id, name }))]
      .filter((o) => o.id !== en.id).sort((a, b) => a.name.localeCompare(b.name));
  }
  // Hosted to-dos can belong to one project.
  const projectOptions = en.kind === "todo" ? await api.notes("project").catch(() => []) : [];
  // The names already used as assignees (nothing is built in): offered as suggestions, any other name is fine.
  const assignees = en.kind === "todo" ? [...new Set((await api.notes("todo", "open,in_progress,done,archived").catch(() => [])).map((r) => (r.assignee ?? "").toLowerCase()).filter(Boolean))].sort() : [];
  const projectNow = en.project?.id ?? "";
  if (projectNow && !projectOptions.some((p) => p.id === projectNow)) projectOptions.push({ id: projectNow, name: en.project!.name } as never);
  ctx.openPanel(`
    <form id="editor" class="editor" novalidate>
      <h2>Edit ${escapeHtml(en.kind)}</h2>
      <label>Name <input name="name" required value="${escapeHtml(en.name)}"></label>
      ${isNote ? "" : `<label>Type <span class="hint">${escapeHtml(SUBKIND_HINT[en.kind] ?? "")}</span>
        <input name="subkind" value="${escapeHtml(en.subkind ?? "")}"></label>`}
      <label>Tags <span class="hint">comma separated; searched like words, so "wife, spouse" or "kids" make a person easy to find</span><input name="tags" value="${escapeHtml((meta.tags ?? []).join(", "))}"></label>
      ${en.kind === "todo" ? `<div class="pair">
        <label>Status <select name="status">${options([["open", "Open"], ...(meta.status === "in_progress" ? [["in_progress", "In progress"]] : []), ["done", "Done"], ["archived", "Archived"]] as [string, string][], meta.status ?? "open")}</select></label>
        <label>Due <input type="date" name="due" value="${escapeHtml(meta.due ?? "")}"></label></div>
      <label>Assignee <span class="hint">who does it: a name, or an assistant such as claude</span><input name="assignee" list="assignee-list" value="${escapeHtml(meta.assignee ?? "")}" autocomplete="off"><datalist id="assignee-list">${assignees.map((a) => `<option value="${escapeHtml(a)}">`).join("")}</datalist></label>
      ${`<label>Project <select name="project"><option value="">None</option>${projectOptions.map((p) => `<option value="${escapeHtml(p.id)}"${p.id === projectNow ? " selected" : ""}>${escapeHtml(p.name)}</option>`).join("")}</select></label>`}
      <label>Waiting on <span class="hint">to-dos that must be done first (hold Ctrl or Cmd to pick several)</span>
        <select name="blocked_by" multiple size="${Math.min(6, Math.max(3, blockerOptions.length))}">${blockerOptions.map((o) => `<option value="${escapeHtml(o.id)}"${(en.blocked_by ?? []).includes(o.id) ? " selected" : ""}>${escapeHtml(o.name)}</option>`).join("")}</select></label>` : ""}
      <label>${isNote ? "Detail" : "Write-up"} <span class="hint">markdown; [[Title]] links to another entry</span><textarea name="detail" rows="9" class="grow">${escapeHtml(en.detail ?? "")}</textarea></label>
      <details class="more-fields">
        <summary>More options <span class="hint">confidence, visibility, source</span></summary>
      <div class="pair">
        <label>Confidence <select name="confidence">${options([["confirmed", "Confirmed"], ["inferred", "Inferred"], ["unknown", "Unknown"]], en.confidence)}</select></label>
        <label>Visibility <select name="visibility">${options([["private", "Private"], ["family", "Family"], ["public", "Public"]], en.visibility)}</select></label>
      </div>
      <label class="check"><input type="checkbox" name="sensitive"${en.sensitive ? " checked" : ""}> Sensitive</label>
      ${privateField((en as { private?: boolean }).private)}
      <label>Importance <span class="hint">1 to 10. More important people and notes come first among similar search matches</span>
        <input type="number" name="importance" min="1" max="10" step="1" value="${en.importance ?? 6}"></label>
      <label>Source <input name="source" value="${escapeHtml(en.source ?? "")}"></label>
      <p class="hint">Leave it as it is and you're added to the sources. The kind (${escapeHtml(en.kind)}) is part of its id and can't change.</p>
      </details>
      <div class="problems" role="alert" hidden></div>
      <p class="buttons">
        <button type="submit" class="primary">Save</button>
        <button type="button" class="secondary" data-ed="cancel">Cancel</button>
      </p>
    </form>`);

  const form = document.getElementById("editor") as HTMLFormElement;

  mountMdEditor(form.elements.namedItem("detail") as HTMLTextAreaElement); // before the autoGrow pass: it drops the grow class
  const autoGrow = (t: HTMLTextAreaElement) => { t.style.height = "auto"; t.style.height = `${t.scrollHeight + 2}px`; };
  form.querySelectorAll<HTMLTextAreaElement>("textarea.grow").forEach((t) => { autoGrow(t); t.addEventListener("input", () => autoGrow(t)); });
  const field = <T extends HTMLElement = HTMLInputElement>(name: string) => form.elements.namedItem(name) as unknown as T;
  const problems = form.querySelector(".problems") as HTMLElement;
  const showProblems = (list: string[]) => {
    problems.hidden = !list.length;
    problems.innerHTML = list.length ? `<ul>${list.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>` : "";
  };

  form.addEventListener("click", (ev) => {
    if ((ev.target as HTMLElement).closest("button[data-ed=cancel]")) ctx.cancelEntity(en.id);
  });
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void save();
  });

  async function save() {
    const text = (name: string) => field<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(name).value.trim();
    const draft: Record<string, unknown> = {
      name: text("name"),
      ...(isNote ? {} : { subkind: text("subkind") || null }),
      detail: field<HTMLTextAreaElement>("detail").value.replace(/\s+$/, ""),
      confidence: text("confidence"),
      visibility: text("visibility"),
      sensitive: field("sensitive").checked,
      ...(canPrivate ? { private: field("private").checked } : {}),
      importance: Number(text("importance")) || 6,
      source: text("source"),
    };
    if (!draft.name) return showProblems(["A name is needed."]);
    {
      const next: Record<string, unknown> = { ...(en.meta ?? {}) };
      const tags = text("tags").split(",").map((t) => t.trim()).filter(Boolean);
      if (tags.length) next.tags = tags; else delete next.tags;
      if (en.kind === "todo") {
        // Only an assistant's claim makes a to-do in progress: keep it (and who holds it) untouched, or drop it with any other status.
        Object.assign(next, withStatus(next, text("status") || "open"));
        if (next.status !== "in_progress") for (const k of ["claimed_by", "claimed_at", "claimed_seen"]) delete next[k];
        if (text("due")) next.due = text("due"); else delete next.due;
        if (text("assignee")) next.assignee = text("assignee").toLowerCase(); else delete next.assignee;
        draft.blocked_by = [...field<HTMLSelectElement>("blocked_by").selectedOptions].map((o) => o.value).sort();
        draft.project = text("project") || null;
      }
      draft.meta = next;
    }
    const was = en as unknown as Record<string, unknown>;
    const changes = Object.fromEntries(Object.entries(draft).filter(([k, v]) =>
      k === "source" ? Boolean(v) && v !== en.source
        : k === "meta" ? JSON.stringify(was.meta ?? {}) !== JSON.stringify(v)
        : k === "blocked_by" ? JSON.stringify([...((was.blocked_by as string[]) ?? [])].sort()) !== JSON.stringify(v)
        : k === "project" ? ((was.project as { id: string } | null | undefined)?.id ?? null) !== v
        : (was[k] ?? "") !== (v ?? "")));
    if (!Object.keys(changes).length) {
      ctx.status("No changes");
      ctx.cancelEntity(en.id);
      return;
    }
    const button = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
    button.disabled = true;
    try {
      const saved = await api.editEntity(en.id, changes); // a new name gives it a new id
      entityCache = null; // names in the link picker may have changed
      await ctx.savedEntity(saved?.id ?? en.id, "Saved");
    } catch (err) {
      showProblems(err instanceof ApiError ? err.problems : [(err as Error).message]);
    } finally {
      button.disabled = false;
    }
  }
}
