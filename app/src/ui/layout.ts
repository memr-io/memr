import { useWindowDimensions } from "react-native";

/** Wide screens get a sidebar and the header switch; narrow ones (phones) a tab bar. */
export const WIDE = 761;
export function useWide(): boolean { return useWindowDimensions().width >= WIDE; }
