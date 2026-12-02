#!/bin/sh
# The memr updater: the one container that may touch Docker, and the only one that ever swaps the service for a newer image.
#
# It does nothing on its own. The memr service, when a newer release exists and either "upgrade automatically" is on or a
# person pressed "Upgrade now", writes a version number into /updates/request. This script then:
#   1. checks the Sigstore signature on ghcr.io/memr-io/memrd:<version>: it must have been made by the release workflow of
#      memr-io/memr for exactly the tag v<version>. A failure changes nothing;
#   2. pulls that exact image by the digest the signature covers (not by the tag), and keeps the running image under its
#      version tag, so it can go back;
#   3. backs the database up (the compose file's `backup` service). A failure changes nothing;
#   4. records the version in .env (MEMR_APP_VERSION), runs `init` (applies the database schema of the new version), and
#      recreates only the `memr` service on the new image. The `db` container and its data volume are never touched;
#   5. waits for the container's health check (/healthz). If it does not come up healthy, the old image is started again.
# It writes /updates/status.json (a heartbeat every few seconds, and the result of the last upgrade) for the service to show.
#
# Needs: the Docker socket, /updates (shared with the service), /project (the directory of the compose file and .env), and
# docker, docker compose and cosign on the PATH. The service itself has none of these.
set -u

STATE=${MEMR_UPDATES_DIR:-/updates}
PROJECT=${MEMR_PROJECT_DIR:-/project}
COMPOSE_FILE_NAME=${MEMR_COMPOSE_FILE:-compose.yaml}
PROJECT_NAME=${MEMR_COMPOSE_PROJECT:-}
REGISTRY=${MEMR_REGISTRY:-ghcr.io/memr-io}
SIGNER=${MEMR_SIGNER:-memr-io/memr}
ISSUER=https://token.actions.githubusercontent.com
POLL=${MEMR_UPDATER_POLL:-5}
HEALTH_TIMEOUT=${MEMR_HEALTH_TIMEOUT:-120}
ONCE=${MEMR_UPDATER_ONCE:-}
SELF=${MEMR_UPDATER_VERSION:-unknown}
IMAGE="$REGISTRY/memrd"
# cosign keeps a cache of Sigstore's trust root under $HOME/.sigstore, and this container's filesystem is read-only: with
# nowhere to write it fails ("mkdir /root/.sigstore: read-only file system") and nothing can ever be verified. /tmp is a tmpfs.
TUF_ROOT=${TUF_ROOT:-/tmp/tuf}
export TUF_ROOT
ENVFILE="$PROJECT/.env"

log() { echo "updater: $*"; }
now() { date +%s; }
# Text that is safe inside a JSON string: printable, no quotes or backslashes, short.
clean() { printf '%s' "$1" | tr -d '\000-\037"\\' | cut -c1-300; }

atomic() { # atomic <file>  (content on stdin)
  cat > "$1.tmp" && mv "$1.tmp" "$1"
}

LAST=null
[ -f "$STATE/last.json" ] && LAST=$(cat "$STATE/last.json")

# status <idle|upgrading|unavailable> [problem]
status() {
  p=null
  [ -n "${2:-}" ] && p="\"$(clean "$2")\""
  printf '{"ts":%s,"state":"%s","updater":"%s","problem":%s,"last":%s}\n' "$(now)" "$1" "$(clean "$SELF")" "$p" "$LAST" | atomic "$STATE/status.json"
}

# finish <done|failed|rolled_back> <version> <message>
finish() {
  LAST=$(printf '{"result":"%s","version":"%s","message":"%s","at":%s}' "$1" "$(clean "$2")" "$(clean "$3")" "$(now)")
  printf '%s\n' "$LAST" | atomic "$STATE/last.json"
  log "$1 $2: $3"
  status idle
}

# The compose project this container belongs to (its own label), so it finds the service however the project was named.
project_name() {
  if [ -z "$PROJECT_NAME" ]; then
    PROJECT_NAME=$(docker inspect --format '{{ index .Config.Labels "com.docker.compose.project" }}' "$(hostname)" 2>/dev/null)
    [ -n "$PROJECT_NAME" ] || PROJECT_NAME=memr
  fi
  printf '%s' "$PROJECT_NAME"
}

dc() { docker compose -p "$(project_name)" --project-directory "$PROJECT" -f "$PROJECT/$COMPOSE_FILE_NAME" "$@"; }

# is $1 a higher version than $2 (both x.y.z)?
ver_gt() {
  a=$1; b=$2
  for _ in 1 2 3; do
    x=${a%%.*}; y=${b%%.*}
    [ "$x" -gt "$y" ] && return 0
    [ "$x" -lt "$y" ] && return 1
    case $a in *.*) a=${a#*.} ;; *) a=0 ;; esac
    case $b in *.*) b=${b#*.} ;; *) b=0 ;; esac
  done
  return 1
}

valid_version() { printf '%s' "$1" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; }

container() { dc ps -q memr 2>/dev/null | head -n1; }

label_version() { docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.version" }}' "$1" 2>/dev/null; }

# set_env KEY VALUE: in place (same file, same owner and mode), so a bind-mounted .env stays the person's file.
set_env() {
  tmp=$(mktemp) || return 1
  if [ -f "$ENVFILE" ]; then grep -v "^$1=" "$ENVFILE" > "$tmp"; fi
  printf '%s=%s\n' "$1" "$2" >> "$tmp"
  cat "$tmp" > "$ENVFILE"
  rm -f "$tmp"
}
unset_env() {
  [ -f "$ENVFILE" ] || return 0
  tmp=$(mktemp) || return 1
  grep -v "^$1=" "$ENVFILE" > "$tmp"
  cat "$tmp" > "$ENVFILE"
  rm -f "$tmp"
}

# wait_running <version>: the memr container is on an image of that version, and healthy.
wait_running() {
  t=0
  while [ "$t" -lt "$HEALTH_TIMEOUT" ]; do
    id=$(container)
    if [ -n "$id" ]; then
      h=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$id" 2>/dev/null)
      if [ "$h" = healthy ] && [ "$(label_version "$id")" = "$1" ]; then return 0; fi
      [ "$h" = unhealthy ] && return 1
    fi
    status upgrading
    sleep "${MEMR_HEALTH_STEP:-2}"
    t=$((t + ${MEMR_HEALTH_STEP:-2}))
  done
  return 1
}

upgrade() {
  v=$1
  if ! valid_version "$v"; then finish failed "$v" "That is not a release version."; return; fi
  cid=$(container)
  [ -n "$cid" ] || { finish failed "$v" "The memr service is not running, so there is nothing to upgrade."; return; }
  cur=$(label_version "$cid")
  valid_version "$cur" || { finish failed "$v" "Cannot tell which version is running."; return; }
  ver_gt "$v" "$cur" || { finish failed "$v" "Version $v is not newer than the running $cur."; return; }
  status upgrading

  log "verifying the signature on $IMAGE:$v"
  out=$(cosign verify "$IMAGE:$v" \
    --certificate-identity "https://github.com/$SIGNER/.github/workflows/release.yml@refs/tags/v$v" \
    --certificate-oidc-issuer "$ISSUER" 2>/dev/null) \
    || { finish failed "$v" "The signature on $IMAGE:$v could not be verified. Nothing was changed."; return; }
  digest=$(printf '%s' "$out" | sed -n 's/.*"docker-manifest-digest":"\(sha256:[0-9a-f]\{64\}\)".*/\1/p' | head -n1)
  [ -n "$digest" ] || { finish failed "$v" "The signature did not name an image digest. Nothing was changed."; return; }
  # cosign 2 names the repository, cosign 3 the reference it was asked about (repository:tag): either must be our image
  ref=$(printf '%s' "$out" | sed -n 's/.*"docker-reference":"\([^"]*\)".*/\1/p' | head -n1)
  case $ref in
    "$IMAGE" | "$IMAGE:"*) ;;
    *) finish failed "$v" "The signature is for a different image. Nothing was changed."; return ;;
  esac

  log "pulling $IMAGE@$digest"
  status upgrading
  docker pull "$IMAGE@$digest" >/dev/null 2>&1 \
    || { finish failed "$v" "Could not pull the image. Nothing was changed."; return; }
  [ "$(docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.version" }}' "$IMAGE@$digest" 2>/dev/null)" = "$v" ] \
    || { finish failed "$v" "The image is not version $v. Nothing was changed."; return; }
  # keep what runs now under its own version tag, so going back never needs the network
  old_image=$(docker inspect --format '{{.Image}}' "$cid" 2>/dev/null)
  docker tag "$old_image" "$IMAGE:$cur" || { finish failed "$v" "Could not keep the running image. Nothing was changed."; return; }
  docker tag "$IMAGE@$digest" "$IMAGE:$v" || { finish failed "$v" "Could not tag the new image. Nothing was changed."; return; }

  log "backing the database up"
  status upgrading
  dc run --rm -T backup >/dev/null 2>&1 \
    || { finish failed "$v" "The database backup failed, so nothing was changed."; return; }

  prev_pin=$(grep "^MEMR_APP_VERSION=" "$ENVFILE" 2>/dev/null | tail -n1 | cut -d= -f2-)
  set_env MEMR_APP_VERSION "$v" || { finish failed "$v" "Could not write .env. Nothing was changed."; return; }

  log "applying the new version's database schema"
  status upgrading
  if ! dc run --rm -T --no-deps init >/dev/null 2>&1; then
    if [ -n "$prev_pin" ]; then set_env MEMR_APP_VERSION "$prev_pin"; else unset_env MEMR_APP_VERSION; fi
    finish failed "$v" "Applying the database schema failed; the old version is still running. A backup was made first."
    return
  fi

  log "starting $v"
  status upgrading
  dc up -d --no-deps memr >/dev/null 2>&1
  if wait_running "$v"; then
    finish done "$v" "Upgraded from $cur to $v."
    return
  fi

  log "$v did not come up healthy, going back to $cur"
  set_env MEMR_APP_VERSION "$cur"
  status upgrading
  dc up -d --no-deps memr >/dev/null 2>&1
  if wait_running "$cur"; then
    # the next manual `docker compose up` should follow what the person had: their pin, or the latest
    if [ -n "$prev_pin" ]; then set_env MEMR_APP_VERSION "$prev_pin"; else unset_env MEMR_APP_VERSION; fi
    finish rolled_back "$v" "Version $v did not start healthy, so $cur is running again. The database was backed up first."
  else
    finish failed "$v" "Version $v did not start healthy, and neither did $cur after going back. Check: docker compose logs memr"
  fi
}

# Can this updater do its job? (Docker answers, the compose file is there, the service is found.)
ready() {
  docker info >/dev/null 2>&1 || { status unavailable "cannot reach the Docker socket"; return 1; }
  [ -f "$PROJECT/$COMPOSE_FILE_NAME" ] || { status unavailable "no $COMPOSE_FILE_NAME in the project directory"; return 1; }
  return 0
}

turn() {
  if [ -f "$STATE/request" ]; then
    v=$(head -n1 "$STATE/request" | tr -d '[:space:]')
    rm -f "$STATE/request"
    if ready; then upgrade "$v"; else finish failed "$v" "The updater could not reach Docker or the compose file. Nothing was changed."; fi
  fi
  if ready; then status idle; fi
}

mkdir -p "$STATE" 2>/dev/null
log "started (version $SELF), watching $STATE"
while :; do
  turn
  [ -n "$ONCE" ] && break
  sleep "$POLL"
done
