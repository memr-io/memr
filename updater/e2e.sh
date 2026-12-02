#!/usr/bin/env bash
# The updater against real Docker, by hand (not in CI: it builds images and needs a local registry on 127.0.0.1:5000):
#   updater/e2e.sh          run it, clean up after (even on failure)
# Builds memrd as versions A (this checkout's version), C (a service that never reports healthy) and later D (a good one),
# pushes them to a throwaway registry, starts the published compose file (rewritten to that registry) with the updater on, and
# then upgrades it the way the app does:
#   1. "Upgrade now" through the app's own route: the newest version is C. It must go back to A on its own, data intact.
#   2. "Upgrade automatically" on: nothing is retried for C. Then D appears; "Check now" finds it and it is installed by itself.
# Checked along the way: the service (uid 10001, no Docker socket) can write the request file, the database container is never
# replaced, a backup is taken, .env agrees with what runs (a later `docker compose up -d` changes nothing).
# The one stand-in is cosign, which needs a real GitHub workflow identity to verify anything: the test updater image gets a
# stub that checks it is called with the identity for the right tag and then prints the digest of that image in the registry.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
export COMPOSE_PROJECT_NAME=memr-upd-e2e
REG=127.0.0.1:5000/memr-io
WORK=$(mktemp -d)
PORT=18788
URL=http://127.0.0.1:$PORT
V=$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -n1)
maj=${V%.*}; patch=${V##*.}
A=$V; C=$maj.$((patch + 1)); D=$maj.$((patch + 2))

cleanup() {
  (cd "$WORK/project" 2>/dev/null && docker compose --profile updater --profile backup down -v --remove-orphans >/dev/null 2>&1) || true
  docker rm -f memr-e2e-registry >/dev/null 2>&1 || true
  docker network rm memr-e2e >/dev/null 2>&1 || true
  for v in $A $C $D; do docker rmi -f "$REG/memrd:$v" >/dev/null 2>&1 || true; done
  docker rmi -f "$REG/memr-postgres:$A" "$REG/memr-updater:$A" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT
ok() { echo "ok  $1"; }
die() {
  echo "FAILED: $1"
  docker compose logs --tail 40 updater memr 2>&1 | sed 's/^/    | /'
  docker compose exec -T updater cat /updates/status.json 2>&1 | sed 's/^/    | /'
  exit 1
}

upd() { curl -sS "$URL/api/updates"; }
upd_field() { upd | python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }
last_result() { upd_field '(d["upgrader"]["last"] or {}).get("result", "")'; }
heartbeat() { upd_field 'd["upgrader"]["available"]'; }
latest() { upd_field 'd["latest"]'; }
last_version() { upd_field '(d["upgrader"]["last"] or {}).get("version", "")'; }
version() { docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.version" }}' "$(docker compose ps -q memr)"; }
dbid() { docker compose ps -q db; }
rpc() { curl -sS -H 'Content-Type: application/json' -d "$1" "$URL/mcp"; }
wait_for() { # wait_for <description> <seconds> <command...>
  local d=$1 t=$2; shift 2
  for _ in $(seq 1 "$t"); do "$@" >/dev/null 2>&1 && { ok "$d"; return 0; }; sleep 1; done
  die "$d (waited ${t}s)"
}
is() { [ "$("$1")" = "$2" ]; }

docker network create memr-e2e >/dev/null
docker run -d --name memr-e2e-registry --network memr-e2e --network-alias registry -p 127.0.0.1:5000:5000 registry:2 >/dev/null
build_memrd() { docker build -q --label "org.opencontainers.image.version=$1" -t "$REG/memrd:$1" "$ROOT" >/dev/null && docker push -q "$REG/memrd:$1" >/dev/null; }
build_memrd "$A"
# C: the same service, but its health check can never pass
cat > "$WORK/Dockerfile.bad" <<DOCKER
FROM $REG/memrd:$A
LABEL org.opencontainers.image.version=$C
HEALTHCHECK --interval=2s --timeout=2s --retries=1 CMD ["/memrd", "healthcheck", "--listen", "127.0.0.1:1"]
DOCKER
docker build -q -f "$WORK/Dockerfile.bad" -t "$REG/memrd:$C" "$WORK" >/dev/null
docker push -q "$REG/memrd:$C" >/dev/null
docker build -q -t "$REG/memr-postgres:$A" image >/dev/null
docker push -q "$REG/memr-postgres:$A" >/dev/null
ok "images $A and $C built and pushed to the local registry"

# the updater image, with cosign replaced by the stand-in
mkdir "$WORK/updater"
cp updater/updater.sh "$WORK/updater/"
cat > "$WORK/updater/cosign" <<'STUB'
#!/bin/sh
# stand-in for `cosign verify <image>:<version> --certificate-identity <id> ...`
img=$2; ver=${img##*:}; repo=${img%:*}
while [ "$#" -gt 0 ]; do [ "$1" = --certificate-identity ] && id=$2; shift; done
[ "$id" = "https://github.com/memr-io/memr/.github/workflows/release.yml@refs/tags/v$ver" ] || exit 1
docker pull -q "$img" >/dev/null 2>&1 || exit 1
digest=$(docker inspect --format '{{index .RepoDigests 0}}' "$img" | sed 's/.*@//')
echo "[{\"critical\":{\"identity\":{\"docker-reference\":\"$repo\"},\"image\":{\"docker-manifest-digest\":\"$digest\"}}}]"
STUB
chmod +x "$WORK/updater/cosign"
sed -e '/^FROM ghcr.io\/sigstore/d' -e 's#^COPY --from=cosign .*#COPY cosign /usr/local/bin/cosign#' updater/Dockerfile > "$WORK/updater/Dockerfile"
docker build -q --build-arg VERSION="$A" -t "$REG/memr-updater:$A" "$WORK/updater" >/dev/null

# the project: the published compose file, pointed at the local registry (the service looks there too, over the network)
mkdir "$WORK/project"
sed -e "s#ghcr.io/memr-io/#$REG/#g" -e 's#^\( *\)MEMR_UPDATES_DIR: /updates#&\n\1MEMR_UPDATE_REGISTRY: http://registry:5000#' compose.release.yaml > "$WORK/project/compose.yaml"
printf 'networks:\n  default:\n    name: memr-e2e\n    external: true\n' >> "$WORK/project/compose.yaml"
cat > "$WORK/project/.env" <<ENV
MEMR_DB_ADMIN_PASSWORD=e2e-admin-$RANDOM$RANDOM
MEMR_DB_PASSWORD=e2e-app-$RANDOM$RANDOM
MEMR_VERSION=$A
MEMR_AUTH=none
MEMR_PORT=$PORT
MEMR_REGISTRY=$REG
COMPOSE_PROFILES=updater
ENV
cd "$WORK/project"
docker compose up -d --wait --wait-timeout 300
ok "stack up at $A, updater on"
[ "$(version)" = "$A" ] || die "the service is not $A"

NAME="E2E $RANDOM"
rpc "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"add\",\"arguments\":{\"kind\":\"note\",\"name\":\"$NAME\"}}}" | grep -q change || die "could not add a note"
DB0=$(dbid)
note_there() { rpc "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"search\",\"arguments\":{\"query\":\"$NAME\"}}}" | grep -q "$NAME"; }

# the service runs as 10001 and has no socket; the request file is the only thing it can hand over
docker run --rm --user 10001:10001 -v "${COMPOSE_PROJECT_NAME}_updates:/updates" busybox sh -c 'echo x > /updates/probe && rm /updates/probe' || die "the service's user cannot write the updates volume"
ok "the service's user can write the shared volume"
docker compose exec -T memr /memrd healthcheck >/dev/null
docker inspect "$(docker compose ps -q memr)" --format '{{json .Mounts}}' | grep -q docker.sock && die "the service has the Docker socket"
ok "the service does not have the Docker socket"

wait_for "the app sees the updater's heartbeat" 60 is heartbeat True
wait_for "the app has looked at the registry and sees $C" 90 is latest "$C"

# 1. "Upgrade now" (the app asks for the newest version, C, which never becomes healthy)
code=$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$URL/api/updates/upgrade")
[ "$code" = 202 ] || die "Upgrade now answered $code"
wait_for "it went back by itself" 240 is last_result rolled_back
[ "$(last_version)" = "$C" ] || die "the report is not about $C"
[ "$(version)" = "$A" ] || die "$A is not running after the rollback"
grep -q '^MEMR_APP_VERSION' .env && die ".env still has a pin after the rollback"
ok "back on $A, .env as before"
note_there || die "the note is gone"
[ "$(dbid)" = "$DB0" ] || die "the database container was replaced"
ok "data intact, same database container"
docker compose run --rm -T --no-deps --entrypoint sh backup -c 'ls /backups' | grep -q 'memr-.*\.dump' || die "no backup was taken"
ok "a backup was taken before the switch"

# 2. automatic: a version that just failed is not tried again; a new one is installed
curl -sS -X PUT -H 'Content-Type: application/json' -d '{"auto":true}' "$URL/api/updates/settings" | grep -q '"auto":true' || die "could not turn auto on"
sleep 20
[ "$(last_version)" = "$C" ] && [ "$(version)" = "$A" ] || die "auto retried the version that failed"
ok "automatic upgrades leave a failed version alone"
build_memrd "$D"
curl -sS -X POST "$URL/api/updates/check" | grep -q "\"latest\":\"$D\"" || die "Check now did not find $D"
wait_for "$D was installed automatically" 300 is version "$D"
wait_for "the app reports it" 60 is last_result done
[ "$(last_version)" = "$D" ] || die "the report is not about $D"
grep -q "^MEMR_APP_VERSION=$D\$" .env || die ".env does not carry $D"
grep -q '^MEMR_DB_PASSWORD=' .env || die ".env lost its other lines"
ok ".env records the version and keeps the rest"
note_there || die "the note is gone after the upgrade"
[ "$(dbid)" = "$DB0" ] || die "the database container was replaced"
ok "data intact, same database container"
before=$(docker compose ps -q memr)
docker compose up -d >/dev/null 2>&1
[ "$(docker compose ps -q memr)" = "$before" ] || die "a manual docker compose up recreated the service (it should agree with .env)"
ok "a manual docker compose up agrees with what the updater did"
echo "updater e2e: all ok"
