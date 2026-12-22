// The web has no phone app to draw for (PhoneScreen.native.tsx is the real one); this keeps its native stack out of the web's bundle.
import type { ReactNode } from "react";
import type { ScreenChrome } from "./phone";

export type PhoneScreenProps = ScreenChrome & { title: string; heading?: ReactNode; still?: boolean; header?: ReactNode; children?: ReactNode };
export function PhoneScreen({ children }: PhoneScreenProps) { return <>{children}</>; }
export function EditorChrome(_: { title: string; save: string; busy: boolean; dirty: boolean; leaving: (() => void) | null; onSave: () => void; onCancel: () => void }) { return null; }
