import { useQuery } from "@tanstack/react-query";
import { Text } from "react-native";
import { api } from "../core/shared";
import { NotYet, Screen } from "../ui/Screen";
import { useTheme } from "../ui/theme";

export default function Todos() {
  const t = useTheme();
  const manifest = useQuery({ queryKey: ["manifest"], queryFn: () => api.manifest() });
  return (
    <Screen title="To-dos">
      {manifest.data && <Text testID="counts" style={{ color: t.ink2 }}>{manifest.data.counts.events} events · {manifest.data.counts.entities} notes</Text>}
      {manifest.error && <Text style={{ color: t.danger }}>{manifest.error.message}</Text>}
      <NotYet step={3} />
    </Screen>
  );
}
