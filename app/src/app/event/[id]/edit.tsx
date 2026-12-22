// Edit an event.
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { api, plain } from "../../../core/shared";
import { EventEditor } from "../../../ui/EventEditor";
import { Screen } from "../../../ui/Screen";
import { Busy } from "../../../ui/Busy";
import { NotLoaded } from "../../../ui/NotLoaded";

export default function EditEvent() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const q = useQuery({ queryKey: ["event", id], queryFn: () => api.event(id) });
  // only before there is a form: one that is open keeps what was typed, whatever a later read does
  if (q.error && !q.data) return <Screen still title="Couldn't load the event"><NotLoaded error={q.error} onRetry={() => void q.refetch()} /></Screen>;
  if (!q.data) return <Screen still title="…"><Busy /></Screen>;
  return <Screen still title={`Edit: ${plain(q.data.title)}`}><EventEditor key={q.data.id} event={q.data} /></Screen>;
}
