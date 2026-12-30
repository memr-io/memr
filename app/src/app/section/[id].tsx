// One section of Settings, in the phone's look. A wide window has them all on one page.
import { Redirect, useLocalSearchParams } from "expo-router";
import SettingsSection from "../../native/SettingsSection";
import { usePhone } from "../../ui/phone";

export default function Section() {
  const p = useLocalSearchParams<{ id: string }>(), { id, ...rest } = p;
  // a section's own pages (?part=…) share this address: each starts afresh, at its top
  return usePhone() ? <SettingsSection key={JSON.stringify(p)} /> : <Redirect href={{ pathname: "/settings", params: { ...rest, tab: id } } as never} />;
}
