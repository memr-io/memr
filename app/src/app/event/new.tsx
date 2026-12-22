// Add an event, optionally inside another (?parent=, which also takes its lane), in a lane (?lane=) or on a day (?start=, from
// the calendar).
import { useLocalSearchParams } from "expo-router";
import { EventEditor } from "../../ui/EventEditor";
import { Screen } from "../../ui/Screen";

export default function NewEvent() {
  const { parent, lane, start } = useLocalSearchParams<{ parent?: string; lane?: string; start?: string }>();
  return <Screen still title="New event"><EventEditor event={null} defaults={{ ...(parent ? { parent_id: parent } : {}), ...(lane ? { lane } : {}), ...(start && /^\d{4}(-\d{2}(-\d{2})?)?$/.test(start) ? { start } : {}) }} /></Screen>;
}
