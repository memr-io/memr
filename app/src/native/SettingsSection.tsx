// One section of the phone app's Settings, as a page.
import { useLocalSearchParams } from "expo-router";
import { settingsTabs, useHostTabs } from "../app/settings";
import { Meta } from "../ui/bits";
import { Screen } from "../ui/Screen";

export default function SettingsSection() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const tab = settingsTabs(useHostTabs()).find((x) => x.id === id);
  return <Screen title={tab?.label ?? "Settings"}>{tab ? <tab.Body /> : <Meta>There is no such section.</Meta>}</Screen>;
}
