// The app's front door: to-dos, or wherever an address in the old app's form (?tab=, ?timeline=1, #entity=) pointed.
import { Redirect } from "expo-router";
import { fromLegacy } from "../core/routes";

export default function Index() {
  const loc = globalThis.location;
  return <Redirect href={loc ? fromLegacy(loc.search, loc.hash) : "/todos"} />;
}
