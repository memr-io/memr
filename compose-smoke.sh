#!/usr/bin/env bash
# The whole self-hosted stack, end to end, in a throwaway compose project: build, `up`, wait until healthy, then an
# authenticated MCP session over HTTP (initialize, tools/list, add, search), a refusal without the token, and the first-run
# setup wizard (code, password, sign-in, reset).
#   compose-smoke.sh          run it, tear it down (even on failure)
#   compose-smoke.sh --keep   leave it running to look around (project "memr-smoke", port 18787)
set -euo pipefail
# Under pipefail, `producer | grep -q` fails at random (grep exits on the first match, the producer gets SIGPIPE): capture the
# output first and grep the variable.
cd "$(dirname "$0")"
export COMPOSE_PROJECT_NAME=memr-smoke MEMR_PORT=18787
export MEMR_DB_ADMIN_PASSWORD=smoke-admin-$RANDOM$RANDOM MEMR_DB_PASSWORD=smoke-app-$RANDOM$RANDOM
URL=http://127.0.0.1:$MEMR_PORT
down() { [ "${1:-}" = "--keep" ] || docker compose --profile backup down -v --remove-orphans >/dev/null 2>&1; }
trap 'down "${1:-}"' EXIT
docker compose up -d --build --wait --wait-timeout 300
TOKEN=$(docker compose exec -T memr /memrd token)

rpc() { curl -sS -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d "$1" "$URL/mcp"; }
want() { grep -q -- "$3" <<<"$2" || { echo "FAILED: $1: $2"; exit 1; }; echo "ok  $1"; }

want healthz        "$(curl -sS "$URL/healthz")" '"ok"'
want config         "$(curl -sS "$URL/api/config")" '"mode":"selfhost"'
code=$(curl -sS -o /dev/null -w '%{http_code}' -d '{}' "$URL/mcp")
[ "$code" = 401 ] && echo "ok  /mcp without a token is refused" || { echo "FAILED: expected 401, got $code"; exit 1; }
want initialize     "$(rpc '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}')" '"name":"memr.io"'
want tools/list     "$(rpc '{"jsonrpc":"2.0","id":2,"method":"tools/list"}')" '"name":"search"'
NAME="Smoke $RANDOM"
added=$(rpc "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"add\",\"arguments\":{\"kind\":\"note\",\"name\":\"$NAME\"}}}")
want add            "$added" 'change'
want search         "$(rpc "{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"tools/call\",\"params\":{\"name\":\"search\",\"arguments\":{\"query\":\"$NAME\"}}}")" "$NAME"
# A browser on a fresh install: every page sends it to the first-run wizard, which needs the one-time code from the log.
code=$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' "$URL/")
[ "$code" = "303 $URL/setup" ] && echo "ok  / sends a visitor of a fresh install to /setup" || { echo "FAILED: / gave: $code"; exit 1; }
SETUP=$(docker compose exec -T memr /memrd setup-code)
grep -q "setup code $SETUP" <<<"$(docker compose logs memr 2>&1)" && echo "ok  the log prints the setup code"
PW="smoke password $RANDOM$RANDOM"
code=$(curl -sS -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d "{\"code\":\"WRONG-WRONG-CODE\",\"password\":\"$PW\"}" "$URL/setup")
[ "$code" = 400 ] && echo "ok  a wrong setup code is refused" || { echo "FAILED: expected 400, got $code"; exit 1; }
JAR=$(mktemp); trap 'rm -f "$JAR"; down "${1:-}"' EXIT
want setup          "$(curl -sS -c "$JAR" -H 'Content-Type: application/json' -d "{\"code\":\"$SETUP\",\"password\":\"$PW\"}" "$URL/setup")" "\"token\":\"$TOKEN\""
want app-page       "$(curl -sS -b "$JAR" "$URL/")" '/_expo/static/js/web/entry-'
want app-screen     "$(curl -sS -b "$JAR" "$URL/todos")" '/_expo/static/js/web/entry-'
entry=$(curl -sS -b "$JAR" "$URL/" | grep -o '/_expo/static/js/web/entry-[^"]*' | head -1)
js=$(curl -sS "$URL$entry")
want app-js         "${js:0:200}" '.'
want manifest       "$(curl -sS "$URL/manifest.webmanifest")" '"name": "memr"'
want connect-page   "$(curl -sS -b "$JAR" "$URL/api/connect")" "\"token\":\"$TOKEN\""
[ "$(curl -sS -o /dev/null -w '%{http_code}' "$URL/api/connect")" = 401 ] && echo "ok  the token is shown only when signed in" || { echo "FAILED: /api/connect without a session"; exit 1; }
want api-via-cookie "$(curl -sS -b "$JAR" "$URL/api/manifest")" '"counts"'
code=$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' "$URL/setup")
[ "$code" = "303 $URL/login" ] && echo "ok  the wizard is closed once a password exists" || { echo "FAILED: /setup gave: $code"; exit 1; }
code=$(curl -sS -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d "{\"code\":\"$SETUP\",\"password\":\"another $PW\"}" "$URL/setup")
[ "$code" = 409 ] && echo "ok  setup cannot be run twice" || { echo "FAILED: expected 409, got $code"; exit 1; }
grep -q '"ok":true' <<<"$(curl -sS -H 'Content-Type: application/json' -d "{\"password\":\"$PW\"}" "$URL/login")" && echo "ok  the password signs in"
code=$(curl -sS -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d '{"password":"nope"}' "$URL/login")
[ "$code" = 401 ] && echo "ok  a wrong password is refused" || { echo "FAILED: expected 401, got $code"; exit 1; }
# Lost password: reset it from the machine, and the wizard is back (on the running service) with a new code.
grep -q 'setup code: ' <<<"$(docker compose exec -T memr /memrd reset-password)" && echo "ok  reset-password starts the wizard over"
code=$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' "$URL/")
[ "$code" = "303 $URL/setup" ] && echo "ok  the old session no longer opens the app" || { echo "FAILED: / gave: $code"; exit 1; }
# The service is not a superuser, and the second `up` (init again) changes nothing.
[ "$(docker compose exec -T db psql -U postgres -Atc "select rolsuper from pg_roles where rolname = 'memr_app'")" = f ] && echo "ok  memr_app is not a superuser"
docker compose up -d --wait >/dev/null
grep -q "schema is current" <<<"$(docker compose logs init 2>&1)" && echo "ok  init is idempotent"
grep -q 'memr-.*\.dump' <<<"$(docker compose run --rm backup)" && echo "ok  backup wrote a dump"
# No sign-in mode: recreate the service with MEMR_AUTH=none. Tools on this machine just work; a request that names another host
# (DNS rebinding) or comes from another site's page is refused.
MEMR_AUTH=none docker compose up -d --wait memr >/dev/null
want no-auth-mcp    "$(curl -sS -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' "$URL/mcp")" '"name":"search"'
want no-auth-api    "$(curl -sS "$URL/api/manifest")" '"counts"'
code=$(curl -sS -o /dev/null -w '%{http_code}' -H 'Host: evil.example' "$URL/api/manifest")
[ "$code" = 403 ] && echo "ok  no-auth refuses a request naming another host" || { echo "FAILED: expected 403, got $code"; exit 1; }
code=$(curl -sS -o /dev/null -w '%{http_code}' -H 'Origin: https://evil.example' -X POST "$URL/api/changes/1/revert")
[ "$code" = 403 ] && echo "ok  no-auth refuses a cross-site write" || { echo "FAILED: expected 403, got $code"; exit 1; }
# The published compose file (compose.release.yaml) is valid, and the updater is what its description says: on by default,
# the only service with the Docker socket, and a pinned MEMR_APP_VERSION moves the service and not the database.
REL="docker compose -f compose.release.yaml"
$REL config -q && echo "ok  compose.release.yaml is valid"
services=$($REL config --services)
grep -qx updater <<<"$services" || { echo "FAILED: the updater is not part of the published compose file"; exit 1; }
echo "ok  the updater is on by default"
MEMR_APP_VERSION=9.9.9 $REL config --format json | python3 -c '
import json, sys
c = json.load(sys.stdin)["services"]
def socket(s): return any("docker.sock" in str(v.get("source", "")) for v in c[s].get("volumes", []))
assert socket("updater"), "the updater has no socket"
assert not any(socket(s) for s in c if s != "updater"), "something besides the updater has the Docker socket"
assert c["memr"]["image"].endswith("memrd:9.9.9") and c["init"]["image"].endswith("memrd:9.9.9"), "MEMR_APP_VERSION does not move the service"
assert c["db"]["image"].endswith("memr-postgres:latest"), "MEMR_APP_VERSION moved the database"
assert c["memr"]["environment"]["MEMR_UPDATES_DIR"] == "/updates"
assert not c["memr"].get("privileged") and c["updater"]["read_only"] and c["updater"]["cap_drop"] == ["ALL"]
' && echo "ok  only the updater has the Docker socket; MEMR_APP_VERSION moves the service, not the database"
echo "compose smoke: all ok"
