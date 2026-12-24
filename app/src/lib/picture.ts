// Entry pictures in the web app: choosing a file, shrinking it in the browser, and the panel's picture block.
// The file is stored by api.setPicture (api-hosted.ts); the entry only keeps {path, mime, bytes} in data.picture.

export const PICTURE_MIMES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
/** The most the database accepts (private.settings picture.max_bytes); bigger photos are shrunk first. */
export const PICTURE_MAX_BYTES = 5 * 1024 * 1024;
/** Photos are scaled down to at most this many pixels on the long side. */
export const PICTURE_MAX_SIDE = 1600;

/** A photo within that size is still drawn again when it weighs more than this, which also makes a heavy file light. */
export const PICTURE_LIGHT_BYTES = 600_000;

export interface PictureInfo { path: string; mime: string; bytes: number }

/** The pointer on an entry's meta, or null. */
export function pictureOf(meta: unknown): PictureInfo | null {
  const p = (meta as { picture?: Partial<PictureInfo> } | null | undefined)?.picture;
  return p && typeof p.path === "string" && typeof p.mime === "string" && typeof p.bytes === "number" ? { path: p.path, mime: p.mime, bytes: p.bytes } : null;
}

/** The size to draw an image at so its long side is at most `max`, never enlarging. */
export function fitWithin(width: number, height: number, max = PICTURE_MAX_SIDE): { width: number; height: number } {
  const long = Math.max(width, height);
  if (long <= max) return { width, height };
  const k = max / long;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

/** Does this file need shrinking before upload? Animated GIFs are never re-drawn (a canvas keeps only the first frame). */
export function needsShrink(type: string, bytes: number, width: number, height: number): boolean {
  if (type === "image/gif") return false;
  return bytes > PICTURE_LIGHT_BYTES || Math.max(width, height) > PICTURE_MAX_SIDE;
}

/** A problem with the chosen file, or null if it can be used. */
export function pictureProblem(file: { type: string; size: number }): string | null {
  if (!PICTURE_MIMES.includes(file.type)) return "Pick a JPEG, PNG, WebP or GIF picture.";
  if (file.size < 1) return "That file is empty.";
  return null;
}

/** The file to upload: as it is when small enough, else drawn smaller (WebP, or JPEG where the browser cannot write WebP). */
export async function preparePicture(file: File): Promise<Blob> {
  const bad = pictureProblem(file);
  if (bad) throw new Error(bad);
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error("That picture could not be read."); });
  try {
    if (!needsShrink(file.type, file.size, bitmap.width, bitmap.height)) {
      if (file.size > PICTURE_MAX_BYTES) throw new Error(`That GIF is ${(file.size / 1048576).toFixed(1)} MB; the most is ${PICTURE_MAX_BYTES / 1048576} MB.`);
      return file;
    }
    const { width, height } = fitWithin(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("That picture could not be shrunk in this browser.");
    ctx.drawImage(bitmap, 0, 0, width, height);
    const asBlob = (type: string, q: number) => new Promise<Blob | null>((ok) => canvas.toBlob(ok, type, q));
    let out = await asBlob("image/webp", 0.8);
    if (!out || out.type !== "image/webp") out = await asBlob("image/jpeg", 0.8);
    if (!out) throw new Error("That picture could not be shrunk in this browser.");
    if (out.size > PICTURE_MAX_BYTES) throw new Error("That picture is still too big after shrinking.");
    return out;
  } finally { bitmap.close(); }
}

/** The panel's picture block: the picture (its link is filled in after the page is drawn) and the buttons. */
export function pictureHtml(id: string, meta: unknown, esc: (s: string) => string, canEdit = true): string {
  const p = pictureOf(meta);
  const input = `<input type="file" accept="${PICTURE_MIMES.join(",")}" class="picture-input" data-picture-input="${esc(id)}" hidden>`;
  const buttons = canEdit
    ? `<p class="buttons picture-bar"><button type="button" class="secondary" data-picture-pick="${esc(id)}">${p ? "Replace picture" : "Add picture"}</button>${p ? ` <button type="button" class="secondary" data-picture-remove="${esc(id)}">Remove picture</button>` : ""}</p>`
    : "";
  return `${p ? `<figure class="entry-picture"><img alt="" loading="lazy" data-picture-path="${esc(p.path)}" hidden></figure>` : ""}${buttons}${canEdit ? input : ""}`;
}
