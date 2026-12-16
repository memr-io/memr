// The old address of the Notes view (it was called Pages): /pages goes to /notes.
import { Redirect } from "expo-router";

export default function OldPages() { return <Redirect href="/notes" />; }
