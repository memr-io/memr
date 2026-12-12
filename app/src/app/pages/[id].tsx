import { useLocalSearchParams } from "expo-router";
import { NotYet, Screen } from "../../ui/Screen";

export default function Page() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Screen title={id}><NotYet step={3} /></Screen>;
}
