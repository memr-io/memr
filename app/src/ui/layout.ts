import { Dimensions, useWindowDimensions } from "react-native";

/** Wide windows get a sidebar and the header with its search box; narrow ones (phones) the phone app's look (ui/phone.ts). */
export const WIDE = 761;
export function useWide(): boolean { return useWindowDimensions().width >= WIDE; }
/** The same, asked once and outside a component. */
export const narrow = (): boolean => Dimensions.get("window").width < WIDE;
