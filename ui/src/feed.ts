// Phone view: a vertical, year-grouped list of events instead of the horizontal graph.
import type { EventSummary } from "./api.js";
import { laneLabel } from "./lanes.js";
import { escapeHtml, plain } from "./markdown.js";

const PAGE = 120;

export type FeedKind = "event" | "person" | "org";
const KIND_LABEL: Record<FeedKind, string> = { event: "Events", person: "People", org: "Organizations" };
const KIND_ONE: Record<FeedKind, string> = { event: "event", person: "person", org: "organization" };

export interface FeedEntity { id: string; name: string; subkind?: string | null; sensitive?: boolean }

/** The hosted timeline: a switch between events, people and organizations, with a way to add each. */
export interface FeedKinds {
  onKind(kind: FeedKind): void;
  onAddEvent(): void;
  onAddEntity(kind: FeedKind, name: string): void;
  onSelectEntity(id: string): void;
  /** False when the group has no plan: the add controls give way to a note about plans. */
  canAdd(): boolean;
}

export interface FeedOptions {
  /** Set in the hosted app only; the node1 viewer shows events alone. */
  kinds?: FeedKinds;
  onSelect(id: string): void;
  describeDates(e: EventSummary): string;
  /** The note under the count offers to show everything. */
  onShowEverything(): void;
}

export class Feed {
  private events: EventSummary[] = [];
  private shownCount = PAGE;
  private newestFirst = true;
  private selected: string | null = null;
  /** Events less important than this are not loaded (0 or 1 means everything is shown). */
  private hiddenBelow = 0;

  /** Planned events (after today), soonest first, with how many open tasks each has. */
  private upcoming: EventSummary[] = [];
  private taskCounts: Record<string, number> = {};

  private kind: FeedKind = "event";
  private entities: FeedEntity[] = [];
  private loading = false;

  constructor(private el: HTMLElement, private opts: FeedOptions) {
    el.addEventListener("submit", (ev) => {
      const form = (ev.target as HTMLElement).closest<HTMLFormElement>("form[data-feed-new]");
      if (!form || !opts.kinds) return;
      ev.preventDefault();
      const input = form.elements.namedItem("name") as HTMLInputElement;
      const name = input.value.trim();
      if (name) opts.kinds.onAddEntity(this.kind, name);
    });
    el.addEventListener("click", (ev) => {
      const t = ev.target as HTMLElement;
      const k = t.closest<HTMLElement>("[data-feed-kind]");
      if (k && opts.kinds) { opts.kinds.onKind(k.dataset.feedKind as FeedKind); return; }
      if (t.closest("[data-feed-add-event]")) { opts.kinds?.onAddEvent(); return; }
      const ent = t.closest<HTMLElement>("[data-entity]");
      if (ent && opts.kinds) { opts.kinds.onSelectEntity(ent.dataset.entity!); return; }
      if (t.closest("[data-everything]")) { opts.onShowEverything(); return; }
      if (t.closest("[data-more]")) { this.shownCount += PAGE; this.render(); return; }
      if (t.closest("[data-order]")) { this.newestFirst = !this.newestFirst; this.shownCount = PAGE; this.render(); return; }
      const item = t.closest<HTMLElement>("[data-id]");
      if (item) opts.onSelect(item.dataset.id!);
    });
  }

  setEvents(events: EventSummary[], hiddenBelow = 0) {
    this.hiddenBelow = hiddenBelow;
    this.events = events.filter((e) => e.start).sort((a, b) => (a.start! < b.start! ? -1 : a.start! > b.start! ? 1 : b.importance - a.importance));
    this.render();
  }

  /** The events still to come, listed above the past ones. */
  setUpcoming(events: EventSummary[], taskCounts: Record<string, number> = {}) {
    this.upcoming = events.filter((e) => e.start).sort((a, b) => (a.start! < b.start! ? -1 : a.start! > b.start! ? 1 : b.importance - a.importance));
    this.taskCounts = taskCounts;
    this.render();
  }

  /** Show people or organizations instead of events (hosted only). */
  setEntities(kind: FeedKind, entities: FeedEntity[]) {
    this.kind = kind;
    this.entities = entities;
    this.loading = false;
    this.render();
  }

  /** Switch the kind shown; the list follows once it loads. */
  setKind(kind: FeedKind) {
    this.kind = kind;
    this.loading = kind !== "event";
    const old = this.el.querySelector<HTMLInputElement>("form[data-feed-new] input");
    if (old) old.value = ""; // a name typed for one kind does not follow to the next
    this.render();
  }

  private toolbar(): string {
    const k = this.opts.kinds;
    if (!k) return "";
    const switcher = `<div class="seg feed-kinds" role="group" aria-label="What to show">${(Object.keys(KIND_LABEL) as FeedKind[])
      .map((x) => `<button type="button" class="seg-btn${x === this.kind ? " active" : ""}" data-feed-kind="${x}">${KIND_LABEL[x]}</button>`).join("")}</div>`;
    let add: string;
    if (!k.canAdd()) {
      add = `<p class="feed-note">Adding events, people and organizations needs a plan. <a href="/billing" data-open-settings="plan">See plans</a></p>`;
    } else if (this.kind === "event") {
      add = `<div class="feed-add"><button type="button" class="primary" data-feed-add-event>Add event</button></div>`;
    } else {
      add = `<form class="feed-add" data-feed-new><input name="name" required maxlength="200" placeholder="Name of the ${KIND_ONE[this.kind]}" aria-label="Name of the ${KIND_ONE[this.kind]}" autocomplete="off"><button type="submit" class="primary">Add ${KIND_ONE[this.kind]}</button></form>`;
    }
    return `<div class="feed-toolbar">${switcher}${add}</div>`;
  }

  private renderEntities(): string {
    if (this.loading) return `<p class="meta">Loading…</p>`;
    if (!this.entities.length) return `<p class="meta feed-empty">No ${KIND_LABEL[this.kind].toLowerCase()} yet.${this.opts.kinds?.canAdd() ? " Add one above, or ask your assistant to." : ""}</p>`;
    return `<div class="feed-head"><span>${this.entities.length} ${this.entities.length === 1 ? KIND_ONE[this.kind] : KIND_LABEL[this.kind].toLowerCase()}</span></div>` + this.entities.map((e) =>
      `<button type="button" class="feed-item entity-item" data-entity="${escapeHtml(e.id)}">
        <span class="feed-title">${escapeHtml(plain(e.name))}</span>
        ${e.subkind ? `<span class="feed-summary">${escapeHtml(e.subkind)}</span>` : ""}
      </button>`).join("");
  }

  setSelection(id: string | null) {
    this.selected = id;
    this.el.querySelectorAll(".feed-item.selected").forEach((n) => n.classList.remove("selected"));
    if (id) this.el.querySelector(`.feed-item[data-id="${CSS.escape(id)}"]`)?.classList.add("selected");
  }

  private render() {
    if (this.kind !== "event" && this.opts.kinds) {
      // A reload must not wipe a name the person is already typing.
      const input = this.el.querySelector<HTMLInputElement>("form[data-feed-new] input");
      const typed = input?.value ?? "";
      const focused = input !== null && document.activeElement === input;
      this.el.innerHTML = this.toolbar() + this.renderEntities();
      const fresh = this.el.querySelector<HTMLInputElement>("form[data-feed-new] input");
      if (fresh && typed) fresh.value = typed;
      if (fresh && focused) fresh.focus();
      return;
    }
    const list = this.newestFirst ? [...this.events].reverse() : this.events;
    const page = list.slice(0, this.shownCount);
    let year = "";
    const out: string[] = [
      this.toolbar(),
      `<div class="feed-head"><span>${this.events.length} ${this.events.length === 1 ? "event" : "events"}</span>
       <button type="button" class="secondary" data-order>${this.newestFirst ? "Newest first" : "Oldest first"} ⇅</button></div>`,
      ...(this.hiddenBelow > 1 ? [`<p class="feed-note">Smaller details (importance under ${this.hiddenBelow}), like individual flights, are hidden. <button type="button" class="link" data-everything>Show everything</button></p>`] : []),
    ];
    if (this.upcoming.length) {
      out.push(`<h2 class="feed-year feed-upcoming">Coming up</h2>`);
      for (const e of this.upcoming) {
        const n = this.taskCounts[e.id] ?? 0;
        out.push(`<button type="button" class="feed-item planned lane-${escapeHtml(e.lane)}${e.id === this.selected ? " selected" : ""}" data-id="${escapeHtml(e.id)}">
          <span class="feed-meta"><span class="feed-lane">${escapeHtml(laneLabel(e.lane))}</span><span class="feed-date">${escapeHtml(this.opts.describeDates(e))}</span>${n ? `<span class="feed-tasks">${n} open task${n === 1 ? "" : "s"}</span>` : ""}</span>
          <span class="feed-title">${escapeHtml(plain(e.title))}</span>
          ${e.summary ? `<span class="feed-summary">${escapeHtml(plain(e.summary))}</span>` : ""}
        </button>`);
      }
    }
    for (const e of page) {
      const y = e.start!.slice(0, 4);
      if (y !== year) { year = y; out.push(`<h2 class="feed-year">${y}</h2>`); }
      const fuzzy = e.start_precision !== "day" ? " fuzzy" : "";
      out.push(`<button type="button" class="feed-item lane-${escapeHtml(e.lane)}${fuzzy}${e.id === this.selected ? " selected" : ""}" data-id="${escapeHtml(e.id)}">
        <span class="feed-meta"><span class="feed-lane">${escapeHtml(laneLabel(e.lane))}</span><span class="feed-date">${escapeHtml(this.opts.describeDates(e))}</span></span>
        <span class="feed-title">${escapeHtml(plain(e.title))}</span>
        ${e.summary ? `<span class="feed-summary">${escapeHtml(plain(e.summary))}</span>` : ""}
      </button>`);
    }
    if (list.length > page.length) out.push(`<button type="button" class="feed-more" data-more>Show ${Math.min(PAGE, list.length - page.length)} more</button>`);
    if (!list.length && !this.upcoming.length) out.push(`<p class="meta feed-empty">No events at this level of detail. Try "Everything" in Filters.</p>`);
    this.el.innerHTML = out.join("");
  }
}
