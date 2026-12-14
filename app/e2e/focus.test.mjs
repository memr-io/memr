// Keyboard focus shows the style guide's ring: 2px in the accent color (light and dark), not the browser's own.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { start } from "./helpers.mjs";

let h;
before(async () => { h = await start("dist-mock"); });
after(async () => { await h?.close(); });

for (const [scheme, accent] of [["light", "rgb(47, 93, 74)"], ["dark", "rgb(127, 184, 157)"]]) {
  test(`a control reached with Tab gets the accent ring (${scheme})`, async () => {
    const page = await h.open("/todos");
    await page.emulateMedia({ colorScheme: scheme });
    await page.getByRole("navigation", { name: "Views" }).waitFor({ timeout: 15_000 });
    for (let i = 0; i < 3; i++) await page.keyboard.press("Tab");
    const ring = await page.evaluate(() => {
      const s = getComputedStyle(document.activeElement);
      return { tag: document.activeElement.tagName, style: s.outlineStyle, width: s.outlineWidth, color: s.outlineColor, offset: s.outlineOffset };
    });
    assert.notEqual(ring.tag, "BODY", "Tab reached a control");
    assert.deepEqual({ style: ring.style, width: ring.width, color: ring.color, offset: ring.offset }, { style: "solid", width: "2px", color: accent, offset: "2px" }, JSON.stringify(ring));
    assert.deepEqual(page.errors, []);
    await page.close();
  });
}
