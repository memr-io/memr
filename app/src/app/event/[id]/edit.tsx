// Edit an event.
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { errorText } from "../../../core/notes";
import { api, plain } from "../../../core/shared";
import { Btn, Meta } from "../../../ui/bits";
import { EventEditor } from "../../../ui/EventEditor";
import { Screen } from "../../../ui/Screen";
import { Busy } from "../../../ui/Busy";

export default function EditEvent() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const q = useQuery({ queryKey: ["event", id], queryFn: () => api.event(id) });
  if (q.error) return <Screen still title="Couldn't load the event"><Meta>{errorText(q.error)}</Meta><Btn text="Retry" onPress={() => void q.refetch()} /></Screen>;
  if (!q.data) return <Screen still title="…"><Busy /></Screen>;
  return <Screen still title={`Edit: ${plain(q.data.title)}`}><EventEditor key={q.data.id} event={q.data} /></Screen>;
}
