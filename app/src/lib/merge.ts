// Deleting an entry from its own page, or merging it into another entry of the same kind (an old place replaced by a
// looked-up one): what points at it, and the writes that move those things before it goes. Each write is its own change,
// so every step can be undone from Recent changes.
import type { Api, Backlink, EntityDetail, EventSummary, TreeNode } from "./api.js";

/** What points at an entry: the events linked to it, the entries inside it, and the entries whose [[links]] name it. */
export interface Ties { events: EventSummary[]; children: TreeNode[]; backlinks: Backlink[]; parent: { id: string; name: string; kind: string } | null }

type Reader = Pick<Api, "tree">;
type Writer = Pick<Api, "event" | "editEvent" | "entity" | "editEntity" | "removeEntity" | "tree">;

export async function tiesOf(api: Reader, en: EntityDetail): Promise<Ties> {
  const tree = await api.tree(en.id).catch(() => null);
  const up = tree?.ancestors.at(-1);
  return {
    events: en.events ?? [],
    children: tree?.children ?? [],
    backlinks: (en.backlinks ?? []).filter((b) => b.id !== en.id),
    parent: up ? { id: up.id, name: up.name, kind: up.kind } : null,
  };
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The ties as one line for a confirmation ("" when nothing points at it). */
export function describeTies(t: Ties): string {
  const parts = [
    t.events.length ? `${count(t.events.length, "event")} ${t.events.length === 1 ? "links" : "link"} to it` : "",
    t.children.length ? `${count(t.children.length, "entry", "entries")} ${t.children.length === 1 ? "sits" : "sit"} inside it` : "",
    t.backlinks.length ? `${t.backlinks.map((b) => `“${b.title}”`).join(", ")} ${t.backlinks.length === 1 ? "names" : "name"} it in a [[link]]` : "",
  ].filter(Boolean);
  return parts.length ? `${parts.join("; ")}.` : "Nothing links to it.";
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Point [[old…]] links (by title or id, any case, keeping #section and |label) at a new target. */
export function retarget(text: string, olds: string[], next: string): string {
  let out = text;
  for (const old of olds.filter((o) => o.trim())) {
    out = out.replace(new RegExp(`\\[\\[\\s*${escape(old.trim())}\\s*(?=[\\]|#])`, "gi"), `[[${next}`);
  }
  return out;
}

/** Delete an entry. What sits inside it moves up to its own parent (or the top level), so nothing is left hanging. */
export async function deleteEntry(api: Writer, en: EntityDetail, ties: Ties): Promise<void> {
  for (const c of ties.children) await api.editEntity(c.id, { project: ties.parent?.id ?? null } as never);
  await api.removeEntity(en.id);
}

/** Merge `from` into `to`: its events link to `to` instead, what is inside it moves into `to`, [[links]] that named it name
 * `to`, then `from` is deleted. Returns a line saying what moved. */
export async function mergeEntry(api: Writer, from: EntityDetail, to: { id: string; name: string }, ties: Ties): Promise<string> {
  if (from.id === to.id) throw new Error("Pick a different entry to merge into.");
  for (const s of ties.events) {
    const ev = await api.event(s.id);
    const seen = new Set<string>();
    const links = ev.links
      .map((l) => ({ entity_id: l.entity_id === from.id ? to.id : l.entity_id, role: l.role }))
      .filter((l) => { const k = `${l.role} ${l.entity_id}`; if (seen.has(k)) return false; seen.add(k); return true; });
    await api.editEvent(s.id, { links });
  }
  for (const c of ties.children) if (c.id !== to.id) await api.editEntity(c.id, { project: to.id } as never);
  const olds = [from.name, from.id];
  for (const b of ties.backlinks) {
    if (b.id === to.id) continue;
    if (b.kind === "event") {
      const ev = await api.event(b.id);
      const detail = retarget(ev.detail ?? "", olds, to.name);
      const summary = retarget(ev.summary ?? "", olds, to.name);
      if (detail !== (ev.detail ?? "") || summary !== (ev.summary ?? "")) await api.editEvent(b.id, { detail, summary });
    } else {
      const en = await api.entity(b.id);
      const detail = retarget(en.detail ?? "", olds, to.name);
      if (detail !== (en.detail ?? "")) await api.editEntity(b.id, { detail });
    }
  }
  await api.removeEntity(from.id);
  const moved = [
    ties.events.length ? count(ties.events.length, "event") : "",
    ties.children.length ? count(ties.children.length, "entry", "entries") : "",
    ties.backlinks.length ? count(ties.backlinks.length, "link") : "",
  ].filter(Boolean);
  return `Merged into ${to.name}${moved.length ? `: moved ${moved.join(", ")}` : ""}. Undo it from Recent changes.`;
}
