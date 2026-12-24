// The theme's palettes meet the style guide's contrast minimums in both modes: "who" tags are text (4.5:1) and the colors
// for custom lanes are graphics (3:1), against the page, card (surface) and raised surfaces. theme.ts imports react-native,
// so its two token blocks are read as text.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../src/ui/theme.ts", import.meta.url), "utf8");
const blocks = [["light", src.slice(src.indexOf("const light"), src.indexOf("const dark"))], ["dark", src.slice(src.indexOf("const dark"))]];
const one = (b, k) => b.match(new RegExp(`\\b${k}: "(#[0-9a-f]{6})"`))[1];
const list = (b, k) => [...b.match(new RegExp(`\\b${k}: \\[([^\\]]+)\\]`))[1].matchAll(/#[0-9a-f]{6}/g)].map((m) => m[0]);
const lum = (h) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [lo, hi] = [lum(a), lum(b)].sort((x, y) => x - y); return (hi + 0.05) / (lo + 0.05); };

const { LANE_COLORS, laneColorChoices } = await import("../src/ui/lane-colors.ts");

for (const [mode, b] of blocks) {
  const grounds = ["page", "surface", "raised"].map((k) => one(b, k));
  test(`${mode}: who tags are readable text and new-lane colors stand out`, () => {
    for (const [key, min, n] of [["who", 4.5, 6], ["newLanes", 3, 8]]) {
      const colors = list(b, key);
      assert.equal(colors.length, n, `${mode} ${key} count`);
      for (const c of colors) for (const g of grounds) assert.ok(ratio(c, g) >= min, `${mode} ${key} ${c} on ${g}: ${ratio(c, g).toFixed(2)} < ${min}`);
    }
  });
  test(`${mode}: every color the phone offers for a lane stands out`, () => {
    for (const [c, name] of LANE_COLORS) for (const g of grounds) assert.ok(ratio(c, g) >= 3, `${mode} ${name} on ${g}: ${ratio(c, g).toFixed(2)} < 3`);
  });
}

test("a lane's color that is not on offer is offered first; each color and name is offered once", () => {
  assert.deepEqual(laneColorChoices([["#EB6834", "Original color"], ["#eb6834", "Its color now"], ["#E34948", "Red already"]]), [["#eb6834", "Original color"], ...LANE_COLORS]);
  assert.deepEqual(laneColorChoices([]), LANE_COLORS);
  for (const i of [0, 1]) assert.equal(new Set(LANE_COLORS.map((c) => c[i])).size, LANE_COLORS.length);
});
