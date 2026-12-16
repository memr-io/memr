// The old address of one note (/pages/<id>): it opens at /notes/<id>.
import { Redirect, useLocalSearchParams } from "expo-router";

export default function OldPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Redirect href={`/notes/${encodeURIComponent(id)}` as never} />;
}
