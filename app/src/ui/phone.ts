// True where the phone's look is drawn: inside the phone app (memr.io's phone/, whose root is native/Root.tsx), with the system's stacks,
// headers and sheets, and in a narrow browser window (ui/Shell.tsx), with the same screens under a header of our own. Controls are sized
// for a finger. False in a wide window.
import { createContext, useContext } from "react";

export const PhoneApp = createContext(false);
export const usePhone = (): boolean => useContext(PhoneApp);

/** Something a screen can do, shown in the phone app's header: an icon, or its words when it has none. */
export type Action = { label: string; icon?: "add" | "search" | "options" | "edit"; text?: string; onPress: () => void; disabled?: boolean; strong?: boolean };
/** The rest of what it can do, behind the header's "…" button. */
export type MenuAction = { id: string; title: string; danger?: boolean; on?: boolean; run: () => void };
/** What a page tells the phone app's header (ui/Screen.tsx passes it on). */
export type ScreenChrome = { actions?: Action[]; menu?: MenuAction[] };

/** The phone app's sheet for adding `kinds` ("todo", "todo,note", or "notes" for every kind there is), maybe inside an entry. */
export const addSheet = (kinds: string, into?: { id: string; name: string }, more: Record<string, string | undefined> = {}): string => {
  const q = Object.entries({ kinds, parent: into?.id, into: into?.name, ...more }).filter((x): x is [string, string] => !!x[1]);
  return `/add?${q.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}`;
};

/** Sizes for a finger: 44 is the smallest comfortable target, and fields and buttons are rounder than on the web. */
export const touch = { target: 44, radius: 10, pad: 16 };
