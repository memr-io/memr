// For the iOS simulator run (e2e/ios-simulator.sh): the app walks through its screens by itself, so the script can
// screenshot each without tapping or opening links (iOS asks "Open in memr?" for every link it is sent). After each screen
// has had time to draw it writes "[memr-tour] ready <name>" to the system log (console.error: a Release build logs only
// errors), and the script waits for that line before its screenshot. Only in a mock build with EXPO_PUBLIC_MEMR_TOUR=1.
import { router } from "expo-router";

export const TOUR: [name: string, path: string][] = [["todos", "/todos"], ["search", "/search?q=house"], ["timeline", "/timeline"], ["settings", "/settings"]];
const DRAW_MS = 6_000;
const STAY_MS = 25_000;

export function startTour(): void {
  TOUR.forEach(([name, path], i) => {
    const at = i * (DRAW_MS + STAY_MS);
    setTimeout(() => router.navigate(path as never), at);
    setTimeout(() => console.error(`[memr-tour] ready ${name}`), at + DRAW_MS);
  });
}
