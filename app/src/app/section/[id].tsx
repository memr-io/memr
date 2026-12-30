// One section of Settings, in the phone's look. A wide window has them all on one page.
import { Redirect, useLocalSearchParams } from "expo-router";
import SettingsSection from "../../native/SettingsSection";
import { usePhone } from "../../ui/phone";

export default function Section() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return usePhone() ? <SettingsSection /> : <Redirect href={`/settings?tab=${encodeURIComponent(id)}` as never} />;
}
