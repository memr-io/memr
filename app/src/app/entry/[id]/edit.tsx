// Edit an entry that is not an event (pages too: they open here from their page's Edit).
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { errorText } from "../../../core/notes";
import { api, plain } from "../../../core/shared";
import { Btn, Meta } from "../../../ui/bits";
import { EntityEditor } from "../../../ui/EntityEditor";
import { Screen } from "../../../ui/Screen";
import { Busy } from "../../../ui/Busy";

export default function EditEntry() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const q = useQuery({ queryKey: ["entity", id, "edit"], queryFn: () => api.entity(id) });
  if (q.error) return <Screen still title="Couldn't load it"><Meta>{errorText(q.error)}</Meta><Btn text="Retry" onPress={() => void q.refetch()} /></Screen>;
  if (!q.data) return <Screen still title="…"><Busy /></Screen>;
  return <Screen still title={`Edit ${q.data.kind}: ${plain(q.data.name)}`}><EntityEditor key={q.data.id} en={q.data} /></Screen>;
}
