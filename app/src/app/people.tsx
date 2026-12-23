// The old People view's address: people, places and orgs are types of note now (Notes, with the People, Places or Orgs chip).
import { Redirect, useLocalSearchParams } from "expo-router";
import { peopleKind } from "../core/people";

export default function People() {
  const p = useLocalSearchParams<{ kind?: string }>();
  return <Redirect href={`/notes?type=${peopleKind(p.kind)}` as never} />;
}
