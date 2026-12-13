#!/usr/bin/env bash
# Installs the simulator build of the app, lets it tour a few screens (a mock build with EXPO_PUBLIC_MEMR_TOUR=1), and fails if it stopped
# running or its log shows a JavaScript error. Screenshots go to $2. Run from app/ on a Mac: bash e2e/ios-simulator.sh APP DIR
set -euo pipefail
app="$1"; shots="$2"; mkdir -p "$shots" # app: relative to app/
id=dev.memr.simulator # MEMR_BUNDLE_ID in the ios workflow
dev=$(xcrun simctl list devices available -j | node -e '
  const d = JSON.parse(require("fs").readFileSync(0, "utf8")).devices;
  const all = Object.entries(d).filter(([rt]) => rt.includes("iOS")).flatMap(([, l]) => l);
  const p = all.find((x) => /^iPhone \d+$/.test(x.name)) ?? all.find((x) => x.name.startsWith("iPhone"));
  if (!p) process.exit(1); console.log(p.udid);')
echo "simulator $dev"
xcrun simctl boot "$dev" || true
xcrun simctl bootstatus "$dev" -b
xcrun simctl install "$dev" "$app"
since=$(date '+%Y-%m-%d %H:%M:%S')
running() { local list; list=$(xcrun simctl spawn "$dev" launchctl list); [[ "$list" == *"UIKitApplication:$id"* ]]; } # no grep -q: it closes the pipe early (pipefail)
# The app tours its screens by itself (e2e/mock/tour.ts) and logs "[memr-tour] ready <name>" once each has drawn; each
# screenshot waits for that line (up to 2 minutes for the first, while the app starts), then has 25 seconds to be taken.
ready() { # name, seconds to wait
  for _ in $(seq 1 "$2"); do
    if xcrun simctl spawn "$dev" log show --start "$since" --predicate 'process == "memr"' --style compact 2>/dev/null \
      | grep -F "[memr-tour] ready $1" >/dev/null; then return 0; fi
    sleep 1
  done
  return 1
}
xcrun simctl launch "$dev" "$id" >/dev/null
wait=120
for name in todos search timeline settings; do
  ready "$name" "$wait" || { echo "the app never said $name was ready"; exit 1; }
  xcrun simctl io "$dev" screenshot "$shots/$name.png" >/dev/null
  running || { echo "the app stopped by $name"; exit 1; }
  echo "ok: $name"
  wait=60
done
xcrun simctl spawn "$dev" log show --start "$since" --predicate "process == \"memr\"" --style compact > "$shots/app.log" || true
if grep -E "Unhandled JS Exception|ReferenceError|TypeError|Invariant Violation" "$shots/app.log"; then
  echo "the app logged a JavaScript error (above; whole log in the artifact)"; exit 1
fi
echo "the app ran on every screen with no JavaScript error"
