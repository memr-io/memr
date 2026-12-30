// Keeps everything under /section-sheet/ in one screen of the tab navigator (see app/_layout.tsx), with a history of its own: a section's pages differ only in
// their query, and without this the browser would not see one opened from another as a visit, so its Back would leave the app.
import { Slot } from "expo-router";

export default function Layout() { return <Slot />; }
