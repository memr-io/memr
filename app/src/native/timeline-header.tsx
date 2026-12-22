// The timeline's header in the phone app, the same over its three views: the views to switch between where a title would be (the tab
// under it already says Timeline), and search, what is shown, and adding beside it.
import { useRouter, type ImperativeRouter } from "expo-router";
import { View, useWindowDimensions } from "react-native";
import type { Action } from "../ui/phone";
import { PhoneHeader } from "../ui/PhoneScreen.native";
import { TimelineViews } from "../ui/TimelineViews";

type At = "list" | "graph" | "calendar";
/** Room for the three buttons beside it; a header does not shrink what is put in its middle. */
export function ViewsTitle({ at }: { at: At }) {
  const w = useWindowDimensions().width;
  return <View style={{ width: Math.min(230, w - 160) }}><TimelineViews at={at} /></View>;
}

export const timelineActions = (router: ImperativeRouter, at: At, start?: string): Action[] => [
  { label: "Search", icon: "search", onPress: () => router.push("/search" as never) },
  { label: "What is shown", icon: "options", onPress: () => router.push(`/timeline-options?at=${at}` as never) },
  { label: "Add event", icon: "add", onPress: () => router.push(`/event/new${start ? `?start=${start}` : ""}` as never) },
];

/** The header over the graph and the calendar (the list draws its own). */
export function TimelineHeader({ at, start }: { at: "graph" | "calendar"; start?: string }) {
  const router = useRouter();
  return <PhoneHeader title="Timeline" center={<ViewsTitle key={at} at={at} />} actions={timelineActions(router, at, start)} />;
}
