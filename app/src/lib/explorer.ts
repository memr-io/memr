// The note explorer's data: the person's own top-level projects and notes, then a folder for each other type that has entries
// (People, Places, Orgs, Topics, Goals...), each listing its entries by name. Pure (no React), so it can be tested with plain node.
import { notesOfType, pathTo, type ProjectNode } from "./projects.js";

export interface FolderEntry { id: string; kind: string; name: string }
export interface Folder { id: string; kind: string; label: string; entries: FolderEntry[] }

/** Kinds that sit at the explorer's top level, as a tree; every other kind gets a folder. */
const TOP_KINDS = new Set(["project", "note"]);
/** The folders, in order; a kind not listed comes after these, by name. */
const FOLDERS: [string, string][] = [["person", "People"], ["place", "Places"], ["org", "Orgs"], ["topic", "Topics"], ["goal", "Goals"], ["memory", "Memories"]];

export const folderId = (kind: string): string => `folder:${kind}`;
export const folderLabel = (kind: string): string => FOLDERS.find(([k]) => k === kind)?.[1] ?? `${kind.charAt(0).toUpperCase()}${kind.slice(1)}s`;
/** The folder an address asks to open (/notes?type=person opens People), or "" when it names none. */
export const folderKind = (param: string | undefined): string => (param && !TOP_KINDS.has(param) && /^[a-z]+$/.test(param) ? param : "");

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });

/** The top level's tree: the outline's roots that are projects or plain notes, by name. */
export const explorerTop = (nodes: ProjectNode[]): ProjectNode[] => nodes.filter((n) => TOP_KINDS.has(n.kind)).sort(byName);

/**
 * One folder for each kind with entries: people, places and orgs from `entities`, and every other note type found anywhere in
 * the outline (a topic inside a project is in Topics too). Empty kinds have no folder.
 */
export function explorerFolders(nodes: ProjectNode[], entities: FolderEntry[]): Folder[] {
  const kinds = new Map<string, FolderEntry[]>();
  for (const e of entities) if (!TOP_KINDS.has(e.kind)) (kinds.get(e.kind) ?? kinds.set(e.kind, []).get(e.kind)!).push({ id: e.id, kind: e.kind, name: e.name });
  const seen = new Set<string>();
  const walk = (n: ProjectNode) => { if (!TOP_KINDS.has(n.kind)) seen.add(n.kind); n.children.forEach(walk); };
  nodes.forEach(walk);
  for (const k of seen) if (!kinds.has(k)) kinds.set(k, notesOfType(nodes, k).map((n) => ({ id: n.id, kind: n.kind, name: n.name })));
  const rank = (k: string) => { const i = FOLDERS.findIndex(([x]) => x === k); return i < 0 ? FOLDERS.length : i; };
  return [...kinds].filter(([, es]) => es.length)
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([kind, es]) => ({ id: folderId(kind), kind, label: folderLabel(kind), entries: es.sort(byName) }));
}

/**
 * What to open so the entry being read shows: its branch of the top-level tree, or, when it is not in that tree (a person,
 * a topic at the top), its folder.
 */
export function openFor(top: ProjectNode[], folders: Folder[], currentId: string | undefined): string[] {
  if (!currentId) return [];
  const path = pathTo(top, currentId);
  if (path.length) return path;
  const f = folders.find((x) => x.entries.some((e) => e.id === currentId));
  return f ? [f.id] : [];
}

/** How many of a folder's entries to show at first, and how many more each "Show more" adds: keeps a long folder fast. */
export const FOLDER_PAGE = 200;
