#!/usr/bin/env bash
# Apply the compatibility prelude, the baseline schema and any later migrations (db/migrations), then db/selfhost.sql, to a Postgres container.
# Reports each migration as ok / FAILED with the first error, and keeps going so one run shows every failure.
#
#   db/apply.sh [container]   default container: memr-selfhost-spike (see db/spike.sh)
#
# Never touches anything but the container you name. Refuses supabase_* containers (your real dev stack).
set -uo pipefail
C=${1:-${MEMR_DB_CONTAINER:-memr-selfhost-spike}}
case "$C" in supabase_*) echo "refusing to touch $C (a real Supabase stack)"; exit 2 ;; esac
cd "$(dirname "$0")/.."
psql() { docker exec -i "$C" psql -U postgres -X -q -v ON_ERROR_STOP=1 "$@"; }
# The prelude plays the part of GoTrue and Storage, which own those schemas: run it as the image's admin role
# (postgres, a superuser, in memr-postgres; supabase_admin in the Supabase image: set MEMR_DB_ADMIN).
admin() { docker exec -i "$C" psql -U "${MEMR_DB_ADMIN:-postgres}" -d postgres -X -q -v ON_ERROR_STOP=1 "$@"; }

echo "== prelude"
admin -1 < db/prelude.sql || { echo "prelude FAILED"; exit 1; }
ok=0; bad=0
for f in db/baseline.sql db/migrations/*.sql; do
  [ -f "$f" ] || continue
  out=$(psql -1 < "$f" 2>&1 >/dev/null)
  if [ $? -eq 0 ]; then ok=$((ok+1)); printf 'ok      %s\n' "$(basename "$f")"
  else bad=$((bad+1)); printf 'FAILED  %s\n          %s\n' "$(basename "$f")" "$(echo "$out" | grep -m1 -E 'ERROR|FATAL' | cut -c1-200)"; fi
done
echo "== schema: $ok applied, $bad failed"
echo "== selfhost.sql"
admin < db/selfhost.sql >/dev/null || { echo "selfhost.sql FAILED"; exit 1; }
[ $bad = 0 ]
