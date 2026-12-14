// Reduced motion: the phone's Reduce Motion setting (iOS), Remove animations (Android), or prefers-reduced-motion on the web
// (react-native-web answers from the media query). Motion that only decorates is skipped when it is on.
import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

export function useReducedMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled().then((on) => { if (live) setReduce(on); }).catch(() => {});
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce);
    return () => { live = false; sub?.remove(); };
  }, []);
  return reduce;
}
