// Add an event, optionally inside another (?parent=, which also takes its lane) or in a lane (?lane=).
import { useLocalSearchParams } from "expo-router";
import { EventEditor } from "../../ui/EventEditor";
import { Screen } from "../../ui/Screen";

export default function NewEvent() {
  const { parent, lane } = useLocalSearchParams<{ parent?: string; lane?: string }>();
  return <Screen title="New event"><EventEditor event={null} defaults={{ ...(parent ? { parent_id: parent } : {}), ...(lane ? { lane } : {}) }} /></Screen>;
}
