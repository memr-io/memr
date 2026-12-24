// The colors a phone offers for a lane (a browser has its own color picker), round the color wheel, browns and grays last. A lane's color
// is one value for light and dark, so each stands out (3:1 or more) on the page and on cards in both; the contrast test checks it.
export const LANE_COLORS: [string, string][] = [
  ["#e34948", "Red"], ["#b5651d", "Orange"], ["#a8741a", "Amber"], ["#9a7a12", "Gold"], ["#6b7f2a", "Olive"],
  ["#4d8f3a", "Green"], ["#1f8a5f", "Emerald"], ["#29998b", "Teal"], ["#3b82c4", "Blue"], ["#5a74d6", "Indigo"], ["#7b61c9", "Violet"],
  ["#b04fc4", "Purple"], ["#d6336c", "Pink"], ["#c2558a", "Rose"], ["#8a6d4b", "Brown"], ["#5b7a8c", "Slate"], ["#7d7f86", "Gray"],
];

/** The colors to choose from: those above, after the ones in `own` (its original color, the one it has now) that are not among them. */
export function laneColorChoices(own: [string, string][]): [string, string][] {
  const out: [string, string][] = [];
  for (const [c, name] of own) { const x = c.toLowerCase(); if (![...LANE_COLORS, ...out].some(([y]) => y === x)) out.push([x, name]); }
  return [...out, ...LANE_COLORS];
}
