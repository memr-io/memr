// A sheet that belongs to one section of Settings (sections.ts, or HostTab.Sheet): a small form, or a question before something is done.
import { useLocalSearchParams } from "expo-router";
import { Meta } from "../ui/bits";
import { useSectionTab } from "./sections";
import { Sheet } from "./Sheet";

export default function SectionSheet() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const tab = useSectionTab(id);
  return tab?.Sheet ? <tab.Sheet /> : <Sheet title="Settings"><Meta>There is nothing here.</Meta></Sheet>;
}
