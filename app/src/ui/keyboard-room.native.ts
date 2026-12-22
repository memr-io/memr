// Keeps the field being typed in above the keyboard. iOS's scroll view does it itself (automaticallyAdjustKeyboardInsets);
// Android's leaves a field low on the screen behind the keyboard, so here the page scrolls to it once the keyboard is up.
import { useEffect, useRef, useState, type ComponentRef, type RefObject } from "react";
import { Keyboard, Platform, TextInput, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollView } from "react-native";
import { revealBy } from "../core/reveal";

type Measured = { measureInWindow(cb: (x: number, y: number, w: number, h: number) => void): void };

/** `on`: this page is the one in front; one under a sheet stays where it is when the sheet's field brings the keyboard up. */
export function useKeyboardRoom(scroll: RefObject<ComponentRef<typeof ScrollView> | null>, on = true): { bottom: number; props: object } {
  const [bottom, setBottom] = useState(0);
  const y = useRef(0);
  useEffect(() => {
    if (Platform.OS !== "android" || !on) return;
    let wait: ReturnType<typeof setTimeout> | undefined;
    const shown = Keyboard.addListener("keyboardDidShow", (e) => {
      const field = TextInput.State.currentlyFocusedInput() as unknown as Measured | null;
      const page = scroll.current as unknown as (Measured & { scrollTo(o: { y: number; animated: boolean }): void }) | null;
      if (!field || !page) return;
      const top = e.endCoordinates.screenY;
      clearTimeout(wait);
      // after the tab bar has gone and the page has its new height
      wait = setTimeout(() => page.measureInWindow((_x, py, _w, ph) => {
        setBottom(Math.max(0, py + ph - top));
        wait = setTimeout(() => field.measureInWindow((_fx, fy, _fw, fh) => {
          const by = revealBy({ top: fy, bottom: fy + fh }, { top: py, bottom: Math.min(py + ph, top) });
          if (by) page.scrollTo({ y: y.current + by, animated: true });
        }), 50);
      }), 50);
    });
    const hidden = Keyboard.addListener("keyboardDidHide", () => { clearTimeout(wait); setBottom(0); });
    return () => { clearTimeout(wait); shown.remove(); hidden.remove(); };
  }, [scroll, on]);
  return {
    bottom,
    props: Platform.OS === "ios" ? { automaticallyAdjustKeyboardInsets: on }
      : { onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => { y.current = e.nativeEvent.contentOffset.y; }, scrollEventThrottle: 32 },
  };
}
