// Nothing to do on the web: the browser scrolls to the field being typed in by itself.
export const useKeyboardRoom = (_scroll: unknown, _on?: boolean): { bottom: number; props: object } => ({ bottom: 0, props: {} });
