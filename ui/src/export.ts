// Settings → Your data (self-hosted): everything in one `memr-export` file, saved by the browser, and loading such a file.
// The file is the JSON document alone, or a bundle: a .zip of that document and the picture files (`?pictures=true`).
import { call, post } from "./api.js";

export interface ExportFile {
  format: "memr-export";
  exportedAt: string;
  counts: { entries: number; links: number; history: number };
}

export const exportAll = () => call<ExportFile>("export");

export const exportFileName = (x: ExportFile) => `memr-export-${x.exportedAt.slice(0, 10)}.json`;

export function saveFile(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** The bundle's address: the browser downloads it itself (it can be large), with the name the server gives it. */
export const BUNDLE_URL = "/api/export?pictures=true";

/** Download a URL as a file without leaving the page. */
export function saveUrl(url: string) {
  const a = Object.assign(document.createElement("a"), { href: url, download: "" });
  document.body.append(a);
  a.click();
  a.remove();
}

/** The largest .zip the app may send (the server's cap); a larger one goes through `memrd import`. */
export const MAX_BUNDLE_BYTES = 2 * 1024 ** 3;

/** A zip file starts with these bytes; anything else is read as JSON. */
export const isZip = (head: Uint8Array) => head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 3 && head[3] === 4;

export interface ImportReport {
  added: number;
  already_here: number;
  links: number;
  links_skipped: number;
  lanes_added: number;
  pictures_added: number;
  pictures_dropped: number;
  parents_dropped: number;
}

/** What to send for a file the person picked. The history stays behind: an import ignores it and it is most of the size. */
export function readExport(text: string): Record<string, unknown> {
  let x: Record<string, unknown>;
  try { x = JSON.parse(text); } catch { throw new Error("That is not a JSON file."); }
  if (x?.format !== "memr-export" || x.version !== 1 || !Array.isArray(x.entries)) throw new Error("That is not a memr export file.");
  const { format, version, entries, links, lanes } = x;
  return { format, version, entries, links, lanes };
}

export const importAll = (doc: Record<string, unknown>, dryRun: boolean) =>
  post<ImportReport>(`import${dryRun ? "?dry_run=true" : ""}`, doc);

/** Send a .zip bundle as it is (the server reads the pictures out of it). */
export const importBundle = (file: Blob, dryRun: boolean) =>
  call<ImportReport>(`import${dryRun ? "?dry_run=true" : ""}`, { method: "POST", body: file, headers: { "content-type": "application/zip" } });

/** How to import the picked file: a bundle is sent whole, a JSON document is checked and trimmed first. */
export async function importerFor(file: Blob): Promise<(dryRun: boolean) => Promise<ImportReport>> {
  if (isZip(new Uint8Array(await file.slice(0, 4).arrayBuffer()))) {
    if (file.size > MAX_BUNDLE_BYTES) throw new Error("That file is too large to import here: use `memrd import`.");
    return (dryRun) => importBundle(file, dryRun);
  }
  const doc = readExport(await file.text());
  return (dryRun) => importAll(doc, dryRun);
}
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The report in sentences: what is added first, then only what was left alone or left behind. */
export function describeImport(r: ImportReport, done: boolean): string[] {
  const parts = [count(r.added, "entry", "entries"), count(r.links, "link"), count(r.lanes_added, "lane")];
  if (r.pictures_added) parts.push(count(r.pictures_added, "picture"));
  const out = [`${done ? "Added" : "This adds"} ${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}.`];
  if (r.already_here) out.push(r.already_here === 1 ? "1 entry is already here and is left as it is." : `${r.already_here} entries are already here and are left as they are.`);
  if (r.links_skipped) out.push(`${count(r.links_skipped, "link")} skipped: one end is not here.`);
  if (r.pictures_dropped) out.push(`${count(r.pictures_dropped, "picture")} left out: the file has no usable picture for ${r.pictures_dropped === 1 ? "it" : "them"} (only a .zip export carries pictures).`);
  if (r.parents_dropped) out.push(`${count(r.parents_dropped, "entry", "entries")} placed at the top: the page they were in is not here.`);
  return out;
}
