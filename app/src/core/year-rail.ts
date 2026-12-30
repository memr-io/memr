// The strip of years beside the phone's timeline list: which year a finger is on, and which ones there is room to write. Pure, so it is
// tested on its own.
/** The stop (of `n`, spread evenly over `height`) under a finger at `y`; past either end, the last one there. */
export const stopAt = (y: number, n: number, height: number): number => Math.max(0, Math.min(n - 1, Math.floor((y / (height || 1)) * n)));

/** Which of `n` stops are written out, with at least `gap` pixels each: evenly spaced from the first, and always the last. The others are dots. */
export function written(n: number, height: number, gap: number): Set<number> {
  if (n < 1) return new Set();
  const each = Math.max(1, Math.ceil((gap * n) / Math.max(height, 1)));
  const out = new Set<number>();
  for (let i = 0; i < n - 1; i += each) out.add(i);
  // the last takes the place of one too close to it
  if (out.size > 1) { const near = Math.max(...out); if (n - 1 - near < each) out.delete(near); }
  return out.add(n - 1);
}
