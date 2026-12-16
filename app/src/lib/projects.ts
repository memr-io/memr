// The pure parts of the project pages (no DOM, so they can be tested): nesting the project list with rolled-up
// to-do counts, picking out a project's working notes (rules, decisions, log, scratch), and cutting a running note to its end.

/** Roles a note can play inside a project, through its subkind. Scratch is working space, so it is not shown on the page. */
export const ROLE_KEYS = ["rules", "decisions", "log", "scratch"] as const;
/** The roles the project page shows as cards, in order, with their labels. */
export const SHOWN_ROLES = [["rules", "Rules"], ["decisions", "Decisions"], ["log", "Log"]] as const;
export type ShownRole = (typeof SHOWN_ROLES)[number][0];

export const isRole = (subkind: string | null | undefined): boolean => !!subkind && (ROLE_KEYS as readonly string[]).includes(subkind);

export interface ProjectInput { id: string; name: string; snippet: string; kind?: string; subkind?: string | null; project?: { id: string } | null }
export interface ProjectNode { id: string; name: string; snippet: string; /** The page's kind (project, note, memory...). */ kind: string; /** Open to-dos directly in this page. */ direct: number; /** Open to-dos in it and everything nested in it. */ open: number; children: ProjectNode[] }

/**
 * The pages as a tree: a page whose parent is not itself a listed page is a root, and each page's open count includes
 * everything below it. `openParents` is the parent id of every open to-do. A project's working notes (rules, log...) are left out.
 */
export function nestProjects(all: ProjectInput[], openParents: (string | null | undefined)[]): ProjectNode[] {
  const projects = all.filter((p) => !isRole(p.subkind));
  const byId = new Map(projects.map((p) => [p.id, p]));
  const direct = new Map<string, number>();
  for (const id of openParents) if (id && byId.has(id)) direct.set(id, (direct.get(id) ?? 0) + 1);
  const kids = new Map<string, ProjectInput[]>();
  const roots: ProjectInput[] = [];
  for (const p of projects) {
    const up = p.project?.id;
    if (up && up !== p.id && byId.has(up)) kids.set(up, [...(kids.get(up) ?? []), p]);
    else roots.push(p);
  }
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  const build = (p: ProjectInput, path: Set<string>): ProjectNode => {
    const children = (kids.get(p.id) ?? []).filter((c) => !path.has(c.id)).sort(byName).map((c) => build(c, new Set([...path, c.id])));
    const d = direct.get(p.id) ?? 0;
    return { id: p.id, name: p.name, snippet: p.snippet, kind: p.kind ?? "project", direct: d, open: d + children.reduce((s, c) => s + c.open, 0), children };
  };
  // A loop (a is inside b, b inside a) has no root, so its members would vanish: list them as roots instead.
  const seen = new Set<string>();
  const mark = (n: ProjectNode) => { seen.add(n.id); n.children.forEach(mark); };
  const tree = roots.sort(byName).map((p) => build(p, new Set([p.id])));
  tree.forEach(mark);
  for (const p of [...projects].sort(byName)) { if (seen.has(p.id)) continue; const n = build(p, new Set([p.id])); mark(n); tree.push(n); }
  return tree;
}

/** The ids from a root of the outline down to `id` (both ends included), or [] when `id` is not in it. */
export function pathTo(nodes: ProjectNode[], id: string): string[] {
  for (const n of nodes) {
    if (n.id === id) return [n.id];
    const below = pathTo(n.children, id);
    if (below.length) return [n.id, ...below];
  }
  return [];
}

/** The last `n` non-empty lines of a running note (a log, a list of decisions) and whether earlier lines were left out. */
export function lastLines(text: string | null | undefined, n: number): { text: string; cut: boolean } {
  const lines = (text ?? "").split("\n").filter((l) => l.trim());
  return { text: lines.slice(-n).join("\n"), cut: lines.length > n };
}

const STAMP = /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}) UTC\b/gm;

/** A log or decisions note with each line's `2026-12-14 14:05 UTC` stamp shown in the reader's time zone, as
 * `2026-12-14 9:05 AM` (`timeZone` and `locale` are for tests; left out, the device's own). Lines with only a date, written
 * before lines carried the time, are left as they are. */
export function localStamps(text: string, timeZone?: string, locale?: string): string {
  return text.replace(STAMP, (all, day: string, h: string, m: string) => {
    const at = new Date(`${day}T${h}:${m}:00Z`);
    if (Number.isNaN(at.getTime())) return all;
    // the date stays YYYY-MM-DD like the older lines; the time is written the reader's way
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at).map((x) => [x.type, x.value]));
    const date = `${p.year}-${p.month}-${p.day}`;
    const time = new Intl.DateTimeFormat(locale, { timeZone, hour: "numeric", minute: "2-digit" }).format(at);
    return `${date} ${time}`;
  });
}

/** Role notes a page can show, picked from its direct children by subkind; the first of each role wins. */
export function pickRoles<T extends { subkind?: string | null }>(children: T[]): Partial<Record<ShownRole, T>> {
  const out: Partial<Record<ShownRole, T>> = {};
  for (const [role] of SHOWN_ROLES) { const hit = children.find((c) => c.subkind === role); if (hit) out[role] = hit; }
  return out;
}

/** A tree without its role notes at any level: they have their own place on the page. */
export function withoutRoles<T extends { subkind?: string | null; children: T[] }>(nodes: T[]): T[] {
  return nodes.filter((n) => !isRole(n.subkind)).map((n) => ({ ...n, children: withoutRoles(n.children) }));
}

/** The Notes view's type chips: all, the page types, then people, places and orgs. */
export const NOTE_TYPES: [string, string][] = [
  ["", "All"], ["project", "Projects"], ["topic", "Topics"], ["goal", "Goals"], ["note", "Notes"],
  ["person", "People"], ["place", "Places"], ["org", "Orgs"],
];

/** The type an address asks for (?type=), or "" (all) for none or one the view doesn't have. */
export const noteType = (param: string | undefined): string => NOTE_TYPES.find(([k]) => k && k === param)?.[0] ?? "";

/** Every note of one type in an outline, at any depth, as a flat list by name. */
export function notesOfType(nodes: ProjectNode[], type: string): ProjectNode[] {
  const out: ProjectNode[] = [];
  const walk = (n: ProjectNode) => { if (n.kind === type) out.push({ ...n, children: [] }); n.children.forEach(walk); };
  nodes.forEach(walk);
  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));
}
