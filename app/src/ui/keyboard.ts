// The on-screen keyboard over a web page. A browser lays it over the page's foot and moves nothing out of its way, so what sits there (a sheet,
// the end of a form) makes room for itself.
import { useEffect, useState } from "react";

/** Less than this is the browser's own bars coming and going. */
const LEAST = 100;

/** How much of the window's foot the keyboard covers; 0 without one, and while the page is zoomed. */
export function useKeyboard(): number {
  const [h, setH] = useState(0);
  useEffect(() => {
    const v = typeof window === "undefined" ? null : window.visualViewport;
    if (!v) return;
    const see = () => { const over = Math.round(window.innerHeight - v.height - v.offsetTop); setH(v.scale > 1.01 || over < LEAST ? 0 : over); };
    see();
    v.addEventListener("resize", see); v.addEventListener("scroll", see);
    return () => { v.removeEventListener("resize", see); v.removeEventListener("scroll", see); };
  }, []);
  // with the room made, the field being typed in may be under the edge
  useEffect(() => {
    const el = h ? document.activeElement : null;
    if (el?.matches("input, textarea, [contenteditable]")) el.scrollIntoView({ block: "nearest" });
  }, [h]);
  return h;
}
