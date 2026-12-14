#!/bin/sh
# Prints "true" when a pull request only moves memr's version: its changes are in Cargo.toml and Cargo.lock, and every changed
# line is a `version = "…"` line (the workspace version, and memr's own crates in the lock file). Anything else prints "false".
# A dependency update fails this: it also changes a checksum or source line in Cargo.lock.
# Usage: version-only.sh <owner/repo> <base sha> <head sha>   (needs GH_TOKEN)
set -eu
repo=$1 base=$2 head=$3
files=$(mktemp)
trap 'rm -f "$files"' EXIT
gh api "repos/$repo/compare/$base...$head" --jq '.files[] | [.filename, (.patch // "")] | @json' > "$files"
[ -s "$files" ] || { echo false; exit 0; }
while IFS= read -r f; do
  name=$(printf '%s' "$f" | jq -r '.[0]')
  case $name in Cargo.toml|Cargo.lock) ;; *) echo false; exit 0 ;; esac
  # every added or removed line (not the @@ hunk headers) must be a version line
  odd=$(printf '%s' "$f" | jq -r '.[1]' | grep -E '^[+-]' | grep -Evc '^[+-]version = "[0-9]+\.[0-9]+\.[0-9]+"$' || true)
  [ "$odd" = 0 ] || { echo false; exit 0; }
done < "$files"
echo true
