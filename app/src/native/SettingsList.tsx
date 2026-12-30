// The phone app's Settings: its sections as a list, each opening as a page of its own (SettingsSection), then the deployment's links.
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { Linking } from "react-native";
import { settingsTabs, useHostTabs } from "../app/settings";
import { ext } from "../core/shared";
import { Screen } from "../ui/Screen";
import { Row, RowGroup } from "./Rows";

export default function SettingsList() {
  const router = useRouter();
  const { tab, ...rest } = useLocalSearchParams<{ tab?: string }>();
  const tabs = settingsTabs(useHostTabs());
  // an address that names a section (a link into the app) opens it, with whatever else it says
  if (tab) return <Redirect href={{ pathname: "/section/[id]", params: { ...rest, id: tab } } as never} />;
  const links = ext().links ?? [];
  return (
    <Screen title="Settings">
      <RowGroup>{tabs.map((x) => <Row key={x.id} text={x.label} onPress={() => router.push(`/section/${x.id}` as never)} />)}</RowGroup>
      {links.length ? <RowGroup>{links.map((x) => <Row key={x.href} text={x.label} out onPress={() => void Linking.openURL(x.href)} />)}</RowGroup> : null}
    </Screen>
  );
}
