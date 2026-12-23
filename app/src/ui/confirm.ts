import { Alert, Platform } from "react-native";

/** Ask before something that can't simply be taken back: the browser's confirm on the web, a system alert on a phone. */
export function confirm(message: string, ok = "OK", no = "Cancel"): Promise<boolean> {
  if (Platform.OS === "web") return Promise.resolve(globalThis.confirm?.(message) ?? false);
  return new Promise((resolve) => Alert.alert("", message, [
    { text: no, style: "cancel", onPress: () => resolve(false) },
    { text: ok, style: "destructive", onPress: () => resolve(true) },
  ], { cancelable: true, onDismiss: () => resolve(false) }));
}
