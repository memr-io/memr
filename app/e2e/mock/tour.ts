// For the iOS simulator run (e2e/ios-simulator.sh): the app walks through its screens by itself, one every TOUR_MS, so the
// script can screenshot each without tapping or opening links (iOS asks "Open in memr?" for every link it is sent).
// Only in a mock build with EXPO_PUBLIC_MEMR_TOUR=1.
import { router } from "expo-router";

export const TOUR = ["/todos", "/search?q=house", "/timeline", "/settings"] as const;
export const TOUR_MS = 20_000;

export function startTour(): void {
  TOUR.forEach((path, i) => setTimeout(() => router.navigate(path as never), (i + 1) * TOUR_MS));
}
