// The web has no native menu here: Choice uses the browser's <select> there. This stub keeps @react-native-menu/menu, a
// native module, out of the web bundle (NativeMenu.native.tsx is the real one).
import type { ReactNode } from "react";

export type MenuOption = { id: string; title: string; on?: boolean; danger?: boolean };
export function NativeMenu({ children }: { title: string; options: MenuOption[]; onPick: (id: string) => void; children: ReactNode }) {
  return <>{children}</>;
}
