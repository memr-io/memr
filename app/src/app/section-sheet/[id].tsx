// A small form of one section of Settings, in the phone's look.
import { Redirect, useLocalSearchParams } from "expo-router";
import SectionSheet from "../../native/SectionSheet";
import { usePhone } from "../../ui/phone";
import { SheetPage } from "../../ui/SheetPage";

export default function Sheet() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return usePhone() ? <SheetPage title="Settings"><SectionSheet /></SheetPage> : <Redirect href={`/settings?tab=${encodeURIComponent(id)}` as never} />;
}
