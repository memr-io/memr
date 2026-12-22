// Small taps felt in the hand, one per action and always with something seen as well. A build without the native module (or a phone
// with haptics off) simply feels nothing.
import * as Haptics from "expo-haptics";

const quietly = (f: () => Promise<void>) => { try { f().catch(() => {}); } catch { /* no native module in this build */ } };
export const haptic = {
  /** A box ticked, a month turned, a lane switched. */
  tick: () => quietly(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)),
  /** Something was added or saved. */
  good: () => quietly(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)),
  bad: () => quietly(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)),
};
