#!/usr/bin/env bash
# The updater against real Docker, by hand (not in CI: it builds images and needs a local registry on 127.0.0.1:5000):
#   updater/e2e.sh          run it, clean up after (even on failure)
# Builds memrd as versions A (this checkout's version), C (a service that never reports healthy) and later D (a good one),
# pushes them to a throwaway registry, starts the published compose file (rewritten to that registry) with the updater on, and
# then upgrades it the way the app does:
#   1. "Upgrade now" through the app's own route: the newest version is C. It must go back to A on its own, data intact.
#   2. "Upgrade automatically" on: nothing is retried for C. Then D appears (service, database and updater images, all D);
#      "Check now" finds it and it is installed by itself, and the database container and the updater container come along.
#   3. A service that is current but whose database image and updater are old (here: put back by hand) is caught up by a request
#      for the running version.
# Checked along the way: the service (uid 10001, no Docker socket) can write the request file, the database container is never
# replaced before the service is healthy on the new version, a backup is taken, .env agrees with what runs (a later `docker compose up -d` changes nothing).
# The one stand-in is cosign, which needs a real GitHub workflow identity to verify anything: the test updater image gets a
# stub that checks it is called with the identity for the right tag and then prints the digest of that image in the registry
# (and accepts the provenance check when it is asked the right way).
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD
export COMPOSE_PROJECT_NAME=memr-upd-e2e
REG=127.0.0.1:5000/memr-io
WORK=$(mktemp -d)
PORT=18788
URL=http://127.0.0.1:$PORT
V=$(sed -n '/^version = /{s/^version = "\(.*\)"/\1/p;q;}' Cargo.toml)
maj=${V%.*}; patch=${V##*.}
A=$V; C=$maj.$((patch + 1)); D=$maj.$((patch + 2))

cleanup() {
  (cd "$WORK/project" 2>/dev/null && docker compose --profile backup down -v --remove-orphans >/dev/null 2>&1) || true
  docker rm -f memr-e2e-registry >/dev/null 2>&1 || true
  docker network rm memr-e2e >/dev/null 2>&1 || true
  for v in $A $C $D; do docker rmi -f "$REG/memrd:$v" >/dev/null 2>&1 || true; done
  for v in $A $C $D; do docker rmi -f "$REG/memr-postgres:$v" "$REG/memr-updater:$v" >/dev/null 2>&1 || true; done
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
# The service reports the version it was compiled as, so each image is built from a trimmed copy of the checkout whose version
# is the one it is labelled with (A is the checkout as it is; D is the same code as a later release).
# Without the buildx plugin Docker has only the classic builder (no cache mounts, no Dockerfile.dockerignore): then the two cache
# mounts are taken out of the copy of the Dockerfile (slower, same image).
mkctx() ( # mkctx <dir> <version>; runs from the checkout wherever the script is
  cd "$ROOT"
  mkdir -p "$1"
  cp -r Cargo.toml Cargo.lock crates db compose.release.yaml "$1"/
  mkdir "$1/ui"; tar -C ui --exclude=node_modules --exclude=dist -cf - . | tar -C "$1/ui" -xf -
  if [ "$2" != "$A" ]; then
    sed -i "0,/^version = \"$A\"/s//version = \"$2\"/" "$1/Cargo.toml"
    python3 - "$1/Cargo.lock" "$A" "$2" <<'PY'
import re, sys
p, a, b = sys.argv[1:]
t = open(p).read()
t = re.sub(r'(name = "memr[a-z-]*"\nversion = ")' + re.escape(a) + '"', lambda m: m.group(1) + b + '"', t)
open(p, "w").write(t)
PY
  fi
  if docker buildx version >/dev/null 2>&1; then cp Dockerfile Dockerfile.dockerignore "$1"/
  else sed -e 's#^RUN --mount=type=cache,target=/usr/local/cargo/registry \\$#RUN \\#' -e '/^    --mount=type=cache/d' Dockerfile > "$1/Dockerfile"; fi
)
build_memrd() { # build_memrd <version>
  mkctx "$WORK/ctx-$1" "$1"
  docker build -q --label "org.opencontainers.image.version=$1" -t "$REG/memrd:$1" "$WORK/ctx-$1" >/dev/null && docker push -q "$REG/memrd:$1" >/dev/null
  rm -rf "$WORK/ctx-$1"
}
build_memrd "$A"
# C: the same service, but its health check can never pass
cat > "$WORK/Dockerfile.bad" <<DOCKER
FROM $REG/memrd:$A
LABEL org.opencontainers.image.version=$C
HEALTHCHECK --interval=2s --timeout=2s --retries=1 CMD ["/memrd", "healthcheck", "--listen", "127.0.0.1:1"]
DOCKER
docker build -q -f "$WORK/Dockerfile.bad" -t "$REG/memrd:$C" "$WORK" >/dev/null
docker push -q "$REG/memrd:$C" >/dev/null
# a release is three images with one version (the label is what the updater reads)
build_pg() { docker build -q --label "org.opencontainers.image.version=$1" -t "$REG/memr-postgres:$1" "$ROOT/image" >/dev/null && docker push -q "$REG/memr-postgres:$1" >/dev/null; }
build_pg "$A"
ok "images $A and $C built and pushed to the local registry"

# the updater image, with cosign replaced by the stand-in
mkdir "$WORK/updater"
cp updater/updater.sh "$WORK/updater/"
cat > "$WORK/updater/cosign" <<'STUB'
#!/bin/sh
# stand-in for `cosign verify <image>:<version> --certificate-identity <id> ...`
if [ "$1" = verify-attestation ]; then
  # the provenance check: by digest, SLSA provenance, an identity for a release tag, a CUE policy
  args=" $* "
  case $args in *" --type slsaprovenance1 "*) ;; *) exit 1 ;; esac
  case $args in *" --policy "*.cue" "*) ;; *) exit 1 ;; esac
  case $args in *" --certificate-identity https://github.com/memr-io/memr/.github/workflows/release.yml@refs/tags/v"*) ;; *) exit 1 ;; esac
  case $2 in *@sha256:*) exit 0 ;; *) exit 1 ;; esac
fi
img=$2; ver=${img##*:}; repo=${img%:*}
while [ "$#" -gt 0 ]; do [ "$1" = --certificate-identity ] && id=$2; shift; done
[ "$id" = "https://github.com/memr-io/memr/.github/workflows/release.yml@refs/tags/v$ver" ] || exit 1
docker pull -q "$img" >/dev/null 2>&1 || exit 1
digest=$(docker inspect --format '{{index .RepoDigests 0}}' "$img" | sed 's/.*@//')
echo "[{\"critical\":{\"identity\":{\"docker-reference\":\"$repo\"},\"image\":{\"docker-manifest-digest\":\"$digest\"}}}]"
STUB
chmod +x "$WORK/updater/cosign"
sed -e '/^FROM ghcr.io\/sigstore/d' -e 's#^COPY --from=cosign .*#COPY cosign /usr/local/bin/cosign#' updater/Dockerfile > "$WORK/updater/Dockerfile"
build_updater() { docker build -q --build-arg VERSION="$1" --label "org.opencontainers.image.version=$1" -t "$REG/memr-updater:$1" "$WORK/updater" >/dev/null && docker push -q "$REG/memr-updater:$1" >/dev/null; }
build_updater "$A"
build_pg "$C"; build_updater "$C"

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
ENV
cd "$WORK/project"
docker compose up -d --wait --wait-timeout 300
ok "stack up at $A, updater on"
[ "$(version)" = "$A" ] || die "the service is not $A"

NAME="E2E $RANDOM"
grep -q change <<<"$(rpc "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"add\",\"arguments\":{\"kind\":\"note\",\"name\":\"$NAME\"}}}")" || die "could not add a note"
DB0=$(dbid)
note_there() { grep -q -- "$NAME" <<<"$(rpc "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"search\",\"arguments\":{\"query\":\"$NAME\"}}}")"; }

# the service runs as 10001 and has no socket; the request file is the only thing it can hand over
docker run --rm --user 10001:10001 -v "${COMPOSE_PROJECT_NAME}_updates:/updates" busybox sh -c 'echo x > /updates/probe && rm /updates/probe' || die "the service's user cannot write the updates volume"
ok "the service's user can write the shared volume"
docker compose exec -T memr /memrd healthcheck >/dev/null
grep -q docker.sock <<<"$(docker inspect "$(docker compose ps -q memr)" --format '{{json .Mounts}}')" && die "the service has the Docker socket"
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
grep -q 'memr-.*\.dump' <<<"$(docker compose run --rm -T --no-deps --entrypoint sh backup -c 'ls /backups')" || die "no backup was taken"
ok "a backup was taken before the switch"

# 2. automatic: a version that just failed is not tried again; a new one is installed
grep -q '"auto":true' <<<"$(curl -sS -X PUT -H 'Content-Type: application/json' -d '{"auto":true}' "$URL/api/updates/settings")" || die "could not turn auto on"
sleep 20
[ "$(last_version)" = "$C" ] && [ "$(version)" = "$A" ] || die "auto retried the version that failed"
ok "automatic upgrades leave a failed version alone"
build_memrd "$D"
# the database image and the updater are released with the service: the same version
build_pg "$D"
build_updater "$D"
UP0=$(docker compose ps -q updater)
grep -q "\"latest\":\"$D\"" <<<"$(curl -sS -X POST "$URL/api/updates/check")" || die "Check now did not find $D"
wait_for "$D was installed automatically" 300 is version "$D"
wait_for "the app reports it" 60 is last_result done
[ "$(last_version)" = "$D" ] || die "the report is not about $D"
grep -q "^MEMR_APP_VERSION=$D\$" .env || die ".env does not carry $D"
grep -q '^MEMR_DB_PASSWORD=' .env || die ".env lost its other lines"
ok ".env records the version and keeps the rest"
imgver() { docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.version" }}' "$(docker compose ps -q "$1")"; }
dbver() { imgver db; }
upver() { imgver updater; }
behind() { upd_field 'd["stack_behind"]'; }
wait_for "the database container runs $D" 120 is dbver "$D"
[ "$(dbid)" != "$DB0" ] || die "the database container was not recreated"
grep -q "^MEMR_VERSION=$D\$" .env || die ".env does not carry MEMR_VERSION=$D"
ok "the database image came along; .env follows"
note_there || die "the note is gone after the database image moved"
ok "data intact in the same volume"
wait_for "the updater was replaced by one running $D" 120 is upver "$D"
[ "$(docker compose ps -q updater)" != "$UP0" ] || die "the updater container was not replaced"
wait_for "the new updater heartbeats and reports $D" 90 is heartbeat True
grep -q "\"updater\":\"$D\"" <<<"$(upd)" || die "the app does not see an updater at $D"
grep -q False <<<"$(upd_field 'd["stack_behind"]')" || die "the app still says the install is behind"
[ "$(last_result)" = done ] && [ "$(last_version)" = "$D" ] || die "the report was lost in the hand-over"
grep -q '^memr-updater-handover$' <<<"$(docker ps -a --format '{{.Names}}')" && die "the helper container is still around"
ok "updater replaced by its $D image; the helper is gone"
before="$(docker compose ps -q memr)$(docker compose ps -q db)$(docker compose ps -q updater)"
docker compose up -d >/dev/null 2>&1
[ "$(docker compose ps -q memr)$(docker compose ps -q db)$(docker compose ps -q updater)" = "$before" ] || die "a manual docker compose up recreated something (it should agree with .env)"
ok "a manual docker compose up agrees with what the updater did"

# 3. put the database image and the updater back to A by hand: the service is current, so the app asks for the running version
sed -i "s/^MEMR_VERSION=.*/MEMR_VERSION=$A/" .env
docker compose up -d --no-deps db updater >/dev/null 2>&1
wait_for "the app sees the install behind" 90 is behind True
sed -i "s/^MEMR_VERSION=.*/MEMR_VERSION=$A/" .env
code=$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$URL/api/updates/upgrade")
[ "$code" = 202 ] || die "Upgrade now (catch-up) answered $code"
wait_for "the database image is $D again" 180 is dbver "$D"
wait_for "the updater is $D again" 180 is upver "$D"
note_there || die "the note is gone after the catch-up"
ok "a current service with an old database image and updater is caught up from the app"
echo "updater e2e: all ok"
