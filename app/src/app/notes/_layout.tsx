// Keeps everything under /notes/ in one screen of the tab navigator (see app/_layout.tsx), so the view stays lit inside it, and
// in one frame: on wide screens the explorer sits beside every page of the tab and stays as it is while only the page changes.
import { Slot } from "expo-router";
import { NotesFrame } from "../../ui/Explorer";

export default function Layout() { return <NotesFrame><Slot /></NotesFrame>; }
