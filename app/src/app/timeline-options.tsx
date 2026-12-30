// What the timeline shows, in the phone's look. A wide window has these on the timeline itself.
import { Redirect } from "expo-router";
import TimelineOptions from "../native/TimelineOptions";
import { usePhone } from "../ui/phone";
import { SheetPage } from "../ui/SheetPage";

export default function Options() { return usePhone() ? <SheetPage title="Timeline"><TimelineOptions /></SheetPage> : <Redirect href="/timeline" />; }
