#!/usr/bin/env bash
# Installs the simulator build of the app, opens it on a few screens (by deep link, memr://), and fails if it stopped
# running or its log shows a JavaScript error. Screenshots go to $2. Run from app/ on a Mac: bash e2e/ios-simulator.sh APP DIR
set -euo pipefail
app="$1"; shots="$2"; mkdir -p "$shots" # app: relative to app/
id=io.memr.app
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
look() { # name, deep link (empty: launch)
  if [ -z "$2" ]; then xcrun simctl launch "$dev" "$id" >/dev/null; else xcrun simctl openurl "$dev" "$2"; fi
  sleep 20 # the first launch reads the JavaScript and draws
  xcrun simctl io "$dev" screenshot "$shots/$1.png" >/dev/null
  running || { echo "the app stopped on $1"; exit 1; }
  echo "ok: $1"
}
look todos ""
look search "memr://search"
look timeline "memr://timeline"
look settings "memr://settings"
xcrun simctl spawn "$dev" log show --start "$since" --predicate "process == \"memr\"" --style compact > "$shots/app.log" || true
if grep -E "Unhandled JS Exception|ReferenceError|TypeError|Invariant Violation" "$shots/app.log"; then
  echo "the app logged a JavaScript error (above; whole log in the artifact)"; exit 1
fi
echo "the app ran on every screen with no JavaScript error"
