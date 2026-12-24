// One section of the phone app's Settings, as a page. A section with pages of its own (sections.ts, or HostTab.Page) draws them here, each opened as
// another page of the same address with its own query (/section/<id>?…).
import { useLocalSearchParams } from "expo-router";
import { Meta } from "../ui/bits";
import { Screen } from "../ui/Screen";
import { useSectionTab } from "./sections";

export default function SettingsSection() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const tab = useSectionTab(id);
  if (tab?.Page) return <tab.Page />;
  return <Screen title={tab?.label ?? "Settings"}>{tab ? <tab.Body /> : <Meta>There is no such section.</Meta>}</Screen>;
}
