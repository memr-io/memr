#!/usr/bin/env bash
# Build a fresh throwaway Postgres from the hosted migrations (unchanged) and run the self-hosted tests against it.
#   db/test.sh           rebuild the database, then cargo test
#   db/test.sh --keep    reuse the running one (faster while iterating; its data accumulates)
# The database is a container named memr-selfhost-spike on localhost:54399 (MEMR_DB_CONTAINER and MEMR_DB_PORT override both, to run beside another copy). It is never your real Supabase stack.
set -euo pipefail
cd "$(dirname "$0")"
export MEMR_DB_CONTAINER=${MEMR_DB_CONTAINER:-memr-selfhost-spike} MEMR_DB_PORT=${MEMR_DB_PORT:-54399}; PORT=$MEMR_DB_PORT
if [ "${1:-}" = "--keep" ]; then
  shift; ./spike.sh up >/dev/null
  # Migrations are not idempotent: only build the schema if this database does not have it yet.
  if [ "$(./spike.sh psql -Atqc "select to_regclass('public.entry') is not null")" = "t" ]; then echo "reusing the migrated database"; ./spike.sh psql -q -f - < selfhost.sql >/dev/null
  else ./apply.sh | grep -v '^ok ' | grep -v NOTICE; fi
else
  ./spike.sh reset >/dev/null
  ./apply.sh | grep -v '^ok ' | grep -v NOTICE
fi
./spike.sh psql -q -f - < check-image.sql 2>&1 | grep -v '^$'
cd ..
MEMR_TEST_PG="host=127.0.0.1 port=$PORT user=postgres password=spike dbname=postgres" \
MEMR_TEST_PG_APP="host=127.0.0.1 port=$PORT user=memr_app password=spike-app dbname=postgres" cargo test "$@" 2>&1 | grep -E "^(test |running|error|warning: unused)|test result|panicked|FAILED" 
# The app in a browser against the real service and this database (skipped where the app is not installed and built:
# `npm ci && npm run build` in app, and a Chrome; CHROME_PATH names another binary).
if [ -d app/node_modules/playwright-core ] && [ -f app/dist/index.html ]; then
  echo "== app e2e against memrd"
  cargo build -q -p memrd # cargo test does not build the binary the browser tests serve the app with
  (cd app && MEMR_TEST_PG="host=127.0.0.1 port=$PORT user=postgres password=spike dbname=postgres" \
    MEMR_TEST_PG_APP="host=127.0.0.1 port=$PORT user=memr_app password=spike-app dbname=postgres" \
    node --test --test-reporter=tap e2e/memrd.test.mjs 2>&1 | awk '/^(not )?ok /{d=/^not/} d||/^(ok|not ok) |^# (pass|fail|skipped)/{print}' | grep -v "^  ---$\|^  \.\.\.$")
fi
