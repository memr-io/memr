// Settings → Your data (self-hosted): everything in one `memr-export` file, saved by the browser.
import { call } from "./api.js";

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
