import { createContext } from "react";

/** The screen's scrolling element on the web (react-native-web's ScrollView node), or null: a diagram measures the room to
 *  its right edge from it, to grow past the text column, and a middle-button drag on a diagram scrolls it. */
export const ScreenScroller = createContext<() => HTMLElement | null>(() => null);
