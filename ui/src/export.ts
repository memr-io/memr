// Settings → Your data (self-hosted): everything in one `memr-export` file, saved by the browser, and loading such a file.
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

export interface ImportReport {
  added: number;
  already_here: number;
  links: number;
  links_skipped: number;
  lanes_added: number;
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

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The report in sentences: what is added first, then only what was left alone or left behind. */
export function describeImport(r: ImportReport, done: boolean): string[] {
  const out = [`${done ? "Added" : "This adds"} ${count(r.added, "entry", "entries")}, ${count(r.links, "link")} and ${count(r.lanes_added, "lane")}.`];
  if (r.already_here) out.push(r.already_here === 1 ? "1 entry is already here and is left as it is." : `${r.already_here} entries are already here and are left as they are.`);
  if (r.links_skipped) out.push(`${count(r.links_skipped, "link")} skipped: one end is not here.`);
  if (r.pictures_dropped) out.push(`${count(r.pictures_dropped, "picture")} left out: picture files are not in an export.`);
  if (r.parents_dropped) out.push(`${count(r.parents_dropped, "entry", "entries")} placed at the top: the page they were in is not here.`);
  return out;
}
