// The app against the fixture-backed mock client (tasks-mock-api.ts), for the browser tests. Capabilities are the hosted app's, so the
// tests exercise the richest shape of the UI; `?flavor=selfhost` switches to memrd's.
import { configureHost, startApp } from "@memr/ui";
import { api, invalidateData, watchEntries } from "./tasks-mock-api.js";

const selfhost = new URLSearchParams(location.search).get("flavor") === "selfhost";
configureHost({
  api,
  caps: selfhost
    ? { mode: "selfhost", pictures: false, view_switch: "mode", undo: true, builtin_lanes_deletable: true }
    : { mode: "cloud", pictures: false, view_switch: "section", undo: false, builtin_lanes_deletable: false },
  ext: { watch: watchEntries, invalidate: invalidateData },
});
startApp();
