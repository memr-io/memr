#!/usr/bin/env bash
# A throwaway Postgres for trying the schema, on localhost:54399 only (MEMR_DB_PORT and MEMR_DB_CONTAINER override); never the real dev stack.
# Default image: memr-postgres:dev (image, built on demand). To compare with the Supabase image the migrations were
# first tested on:  MEMR_DB_IMAGE=public.ecr.aws/supabase/postgres:17.12.0.000 MEMR_DB_ADMIN=supabase_admin db/test.sh
#   db/spike.sh up | down | reset | psql [args...]
set -euo pipefail
C=${MEMR_DB_CONTAINER:-memr-selfhost-spike}; PORT=${MEMR_DB_PORT:-54399}; IMG=${MEMR_DB_IMAGE:-memr-postgres:dev}
HERE=$(cd "$(dirname "$0")" && pwd)
case "${1:-}" in
  up)    docker inspect $C >/dev/null 2>&1 && { echo "already running"; exit 0; }
         if [ "$IMG" = memr-postgres:dev ]; then docker build -q -t "$IMG" "$HERE/../image" >/dev/null; fi
         docker run -d --name $C -e POSTGRES_PASSWORD=spike -e MEMR_APP_PASSWORD=spike-app -p 127.0.0.1:$PORT:5432 $IMG >/dev/null
         # The image runs its init scripts on a temporary server, shuts it down and starts for real:
         # wait for that to finish, or the first connections hit "database system is shutting down".
         for i in $(seq 1 90); do
           if grep -q "init process complete" <<<"$(docker logs $C 2>&1)" && docker exec $C pg_isready -U postgres -q 2>/dev/null \
              && docker exec $C psql -U postgres -Atqc "select 1" >/dev/null 2>&1; then echo up; exit 0; fi
           sleep 2
         done; echo "did not start"; exit 1 ;;
  down)  docker rm -f $C >/dev/null 2>&1 || true; echo down ;;
  reset) "$0" down; "$0" up ;;
  psql)  shift; docker exec -i $C psql -U postgres -X "$@" ;;
  image) echo "$IMG" ;;
  *)     echo "usage: $0 up|down|reset|psql"; exit 2 ;;
esac
