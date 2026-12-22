// A sheet that belongs to one section of Settings (HostTab.Sheet): a small form, or a question before something is done.
import { useLocalSearchParams } from "expo-router";
import { settingsTabs, useHostTabs } from "../app/settings";
import { Meta } from "../ui/bits";
import { Sheet } from "./Sheet";

export default function SectionSheet() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const tab = settingsTabs(useHostTabs()).find((x) => x.id === id);
  return tab?.Sheet ? <tab.Sheet /> : <Sheet title="Settings"><Meta>There is nothing here.</Meta></Sheet>;
}
