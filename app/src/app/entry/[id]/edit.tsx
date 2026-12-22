// Edit an entry that is not an event (pages too: they open here from their page's Edit).
import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { api, plain } from "../../../core/shared";
import { EntityEditor } from "../../../ui/EntityEditor";
import { Screen } from "../../../ui/Screen";
import { Busy } from "../../../ui/Busy";
import { NotLoaded } from "../../../ui/NotLoaded";

export default function EditEntry() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const q = useQuery({ queryKey: ["entity", id, "edit"], queryFn: () => api.entity(id) });
  // only before there is a form: one that is open keeps what was typed, whatever a later read does
  if (q.error && !q.data) return <Screen still title="Couldn't load it"><NotLoaded error={q.error} onRetry={() => void q.refetch()} /></Screen>;
  if (!q.data) return <Screen still title="…"><Busy /></Screen>;
  return <Screen still title={`Edit ${q.data.kind}: ${plain(q.data.name)}`}><EntityEditor key={q.data.id} en={q.data} /></Screen>;
}
