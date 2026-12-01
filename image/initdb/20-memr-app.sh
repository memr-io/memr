#!/bin/sh
# The login role the memr service connects as: not a superuser, no tables of its own. It may become `authenticated` for the
# length of one request (set local role), which is what makes row-level security and the plan limits apply, and it may call
# selfhost.owner() (created by `memrd init`). Created only when MEMR_APP_PASSWORD is set, so the image still works bare.
set -eu
if [ -z "${MEMR_APP_PASSWORD:-}" ]; then
  echo "memr-postgres: MEMR_APP_PASSWORD not set; not creating the memr_app role"
  exit 0
fi
psql -v ON_ERROR_STOP=1 -v pw="$MEMR_APP_PASSWORD" --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
create role memr_app login password :'pw' nosuperuser nocreatedb nocreaterole noinherit nobypassrls;
grant authenticated to memr_app with inherit false, set true;
alter role memr_app set search_path = "$user", public, extensions;
SQL
