// The status line at the bottom of the app: the result of the last action, or an error.
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { StyleSheet, Text } from "react-native";
import { usePhone } from "./phone";
import { useTheme } from "./theme";

type Status = { text: string; error: boolean; undo?: () => void } | null;
const Ctx = createContext<{ status: Status; say: (text: string, error?: boolean, undo?: () => void) => void; clear: () => void }>({ status: null, say: () => {}, clear: () => {} });

export function StatusProvider({ children }: { children: ReactNode }) {
  const phone = usePhone();
  const [status, setStatus] = useState<Status>(null);
  const say = useCallback((text: string, error = false, undo?: () => void) => setStatus({ text, error, undo }), []);
  const clear = useCallback(() => setStatus(null), []);
  useEffect(() => {
    if (!status || status.error) return;
    const t = setTimeout(() => setStatus(null), phone && status.undo ? 7000 : 4000);
    return () => clearTimeout(t);
  }, [status, phone]);
  return <Ctx.Provider value={{ status, say, clear }}>{children}</Ctx.Provider>;
}

export const useSay = () => useContext(Ctx).say;
/** What there is to say, for a frame that shows it its own way (the phone app's native/Toast.tsx). */
export const useStatus = () => useContext(Ctx);

export function StatusLine() {
  const t = useTheme();
  const { status } = useContext(Ctx);
  if (!status) return null;
  return <Text role="status" style={[styles.line, { color: status.error ? t.danger : t.ink2, backgroundColor: t.surface, borderTopColor: t.grid }]}>{status.text}</Text>;
}

const styles = StyleSheet.create({ line: { paddingHorizontal: 16, paddingVertical: 6, borderTopWidth: StyleSheet.hairlineWidth, fontSize: 13 } });
