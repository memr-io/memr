#!/bin/sh
# Tests updater.sh against stand-ins for docker and cosign, one scenario at a time (no Docker needed):
#   updater/test.sh            (run with sh; the container runs it under busybox ash: `busybox sh updater/test.sh`)
# Each scenario starts running 0.1.7 with a request for another version, runs one turn of the updater, and checks what it did.
HERE=$(cd "$(dirname "$0")" && pwd)
SH=${SH:-sh}
fails=0
n=0

check() { # check <description> <command...>
  n=$((n + 1))
  d=$1; shift
  if "$@"; then echo "ok   $d"; else echo "FAIL $d"; fails=$((fails + 1)); fi
}
has() { grep -q -- "$2" "$1"; }
hasnt() { ! grep -q -- "$2" "$1"; }
before() { # before <file> <a> <b>: line of a comes before line of b
  a=$(grep -n -- "$2" "$1" | head -n1 | cut -d: -f1); b=$(grep -n -- "$3" "$1" | head -n1 | cut -d: -f1)
  [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ]
}
count() { [ "$(grep -c -- "$2" "$1")" = "$3" ]; }

mk() { # a fresh sandbox
  SB=$(mktemp -d)
  mkdir -p "$SB/bin" "$SB/updates" "$SB/project"
  echo 0.1.7 > "$SB/running"
  : > "$SB/calls"
  printf 'MEMR_DB_PASSWORD=secret\nMEMR_VERSION=latest\n' > "$SB/project/.env"
  echo "name: memr" > "$SB/project/compose.yaml"
  cat > "$SB/bin/docker" <<'STUB'
#!/bin/sh
echo "docker $*" >> "$SB/calls"
case "$1" in
  info) [ -z "${STUB_NO_DOCKER:-}" ]; exit $? ;;
  pull) [ -z "${STUB_PULL_FAIL:-}" ]; exit $? ;;
  tag) exit 0 ;;
  inspect)
    fmt=$3; obj=$4
    case "$fmt" in
      *com.docker.compose.project*) echo "${STUB_PROJECT:-memr}" ;;
      *Labels*) case "$obj" in cid-*) cat "$SB/running" ;; *) echo "${STUB_IMAGE_LABEL:-$(cat "$SB/pulled_version")}" ;; esac ;;
      *.Image*) echo sha256:oldimage ;;
      *Health*)
        v=$(cat "$SB/running")
        case " ${STUB_BAD:-} " in *" $v "*) echo "${STUB_BAD_STATE:-unhealthy}" ;; *) echo healthy ;; esac ;;
    esac ;;
  compose)
    shift
    while [ "$#" -gt 0 ]; do case "$1" in -p|--project-directory|-f) shift 2 ;; *) break ;; esac; done
    case "$1" in
      ps) echo "cid-$(cat "$SB/running")" ;;
      run)
        case "$*" in
          *backup*) [ -z "${STUB_BACKUP_FAIL:-}" ]; exit $? ;;
          *init*) [ -z "${STUB_INIT_FAIL:-}" ]; exit $? ;;
        esac ;;
      up)
        [ -n "${STUB_UP_FAIL:-}" ] && exit 1
        pin=$(grep '^MEMR_APP_VERSION=' "$MEMR_PROJECT_DIR/.env" | tail -n1 | cut -d= -f2-)
        [ -n "$pin" ] && echo "$pin" > "$SB/running"
        exit 0 ;;
    esac ;;
esac
STUB
  cat > "$SB/bin/cosign" <<'STUB'
#!/bin/sh
echo "cosign $*" >> "$SB/calls"
# the real cosign fails on a read-only filesystem unless it is told where to keep its trust cache
[ -n "${TUF_ROOT:-}" ] || { echo "Error: getting Rekor public keys: creating cached local store: mkdir /root/.sigstore: read-only file system" >&2; exit 1; }
echo "TUF_ROOT=$TUF_ROOT" >> "$SB/calls"
[ -z "${STUB_COSIGN_FAIL:-}" ] || exit 1
img=$2; ver=${img##*:}
id=
while [ "$#" -gt 0 ]; do [ "$1" = --certificate-identity ] && id=$2; shift; done
[ "$id" = "https://github.com/memr-io/memr/.github/workflows/release.yml@refs/tags/v$ver" ] || { echo "wrong identity $id" >&2; exit 1; }
echo "$ver" > "$SB/pulled_version"
ref=${STUB_REF:-ghcr.io/memr-io/memrd}
[ -z "${STUB_REF_TAG:-}" ] || ref=$ref:$ver   # cosign 3 names the tag it was asked about
echo "[{\"critical\":{\"identity\":{\"docker-reference\":\"$ref\"},\"image\":{\"docker-manifest-digest\":\"sha256:$(printf 'a%.0s' $(seq 1 64))\"},\"type\":\"cosign container image signature\"}}]"
STUB
  chmod +x "$SB/bin/docker" "$SB/bin/cosign"
}

# run <version-in-request>: one turn of the updater
run() {
  printf '%s\n' "$1" > "$SB/updates/request"
  SB=$SB PATH="$SB/bin:$PATH" MEMR_UPDATES_DIR="$SB/updates" MEMR_PROJECT_DIR="$SB/project" \
    MEMR_UPDATER_ONCE=1 MEMR_HEALTH_TIMEOUT=3 MEMR_HEALTH_STEP=1 MEMR_UPDATER_VERSION=test \
    $SH "$HERE/updater.sh" > "$SB/out" 2>&1
}
last() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print((d.get("last") or {}).get(sys.argv[2],""))' "$SB/updates/status.json" "$1"; }
state() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["state"])' "$SB/updates/status.json"; }
pin() { grep '^MEMR_APP_VERSION=' "$SB/project/.env" | cut -d= -f2-; }
running() { cat "$SB/running"; }

echo "# a good upgrade"
mk; ino=$(ls -i "$SB/project/.env" | cut -d' ' -f1)
run 0.1.8
check "result is done" [ "$(last result)" = done ]
check "the version is the one asked for" [ "$(last version)" = 0.1.8 ]
check "the service now runs 0.1.8" [ "$(running)" = 0.1.8 ]
check "the version is recorded in .env" [ "$(pin)" = 0.1.8 ]
check "the rest of .env is kept" has "$SB/project/.env" MEMR_DB_PASSWORD=secret
check ".env is the same file (owner and mode stay)" [ "$(ls -i "$SB/project/.env" | cut -d' ' -f1)" = "$ino" ]
check "the request is consumed" [ ! -e "$SB/updates/request" ]
check "idle again, with a heartbeat" [ "$(state)" = idle ]
check "the signature is checked against the tag's own release workflow" has "$SB/calls" "cosign verify ghcr.io/memr-io/memrd:0.1.8"
check "the image is pulled by the signed digest, not the tag" has "$SB/calls" "docker pull ghcr.io/memr-io/memrd@sha256:aaaa"
check "the running image is kept under its version" has "$SB/calls" "docker tag sha256:oldimage ghcr.io/memr-io/memrd:0.1.7"
check "cosign is given a place to keep its trust cache (the container is read-only)" has "$SB/calls" "TUF_ROOT=/tmp/tuf"
check "order: verify before pull" before "$SB/calls" 'cosign verify' 'docker pull'
check "order: pull before backup" before "$SB/calls" 'docker pull' 'run --rm -T backup'
check "order: backup before the schema step" before "$SB/calls" 'run --rm -T backup' 'run --rm -T --no-deps init'
check "order: schema step before the swap" before "$SB/calls" 'run --rm -T --no-deps init' 'up -d --no-deps memr'
check "only memr is recreated (db is never named)" hasnt "$SB/calls" "up -d.* db"
check "status.json says which updater wrote it" has "$SB/updates/status.json" '"updater":"test"'

echo "# the project is found from the updater's own label"
mk; STUB_PROJECT=other run 0.1.8
check "it works under another project name" [ "$(last result)" = done ]
check "and uses that name" has "$SB/calls" "docker compose -p other "

echo "# the signature does not verify"
mk; STUB_COSIGN_FAIL=1 run 0.1.8
check "failed" [ "$(last result)" = failed ]
check "the old version still runs" [ "$(running)" = 0.1.7 ]
check "nothing was pulled, backed up or started" hasnt "$SB/calls" "docker pull"
check "no pin was written" [ -z "$(pin)" ]

echo "# a signature for another image"
mk; STUB_REF=ghcr.io/evil/memrd run 0.1.8
check "failed" [ "$(last result)" = failed ]
check "nothing was pulled" hasnt "$SB/calls" "docker pull"

echo "# cosign 3 names repository:tag in what it verified: that is our image too"
mk; STUB_REF_TAG=1 run 0.1.8
check "done" [ "$(last result)" = done ]
echo "# ...but another repository, or one that only starts with our name, is not"
mk; STUB_REF_TAG=1 STUB_REF=ghcr.io/evil/memrd run 0.1.8
check "failed" [ "$(last result)" = failed ]
mk; STUB_REF=ghcr.io/memr-io/memrd-evil run 0.1.8
check "failed (a longer name)" [ "$(last result)" = failed ]
check "nothing was pulled" hasnt "$SB/calls" "docker pull"

echo "# the image is not the version it was signed as"
mk; STUB_IMAGE_LABEL=0.1.6 run 0.1.8
check "failed" [ "$(last result)" = failed ]
check "no backup, no swap" hasnt "$SB/calls" "backup"

echo "# not newer / not a release"
mk; run 0.1.7
check "the same version is refused" [ "$(last result)" = failed ]
check "no signature check for it" hasnt "$SB/calls" cosign
mk; run 0.1.6
check "a downgrade is refused" [ "$(last result)" = failed ]
mk; run "0.1.8; touch $SB/pwned"
check "a request with shell in it is refused" [ "$(last result)" = failed ]
check "and nothing ran" [ ! -e "$SB/pwned" ]
mk; run latest
check "latest is not a version" [ "$(last result)" = failed ]
check "and no docker call changed anything" hasnt "$SB/calls" "docker pull"

echo "# the pull fails (offline)"
mk; STUB_PULL_FAIL=1 run 0.1.8
check "failed, nothing changed" [ "$(last result)" = failed ] && [ "$(running)" = 0.1.7 ] && [ -z "$(pin)" ]

echo "# the backup fails"
mk; STUB_BACKUP_FAIL=1 run 0.1.8
check "failed" [ "$(last result)" = failed ]
check "the schema was not touched" hasnt "$SB/calls" "init"
check "nothing was swapped, no pin" [ "$(running)" = 0.1.7 ] && [ -z "$(pin)" ]

echo "# the schema step fails"
mk; echo MEMR_APP_VERSION=0.1.7 >> "$SB/project/.env"; STUB_INIT_FAIL=1 run 0.1.8
check "failed" [ "$(last result)" = failed ]
check "the earlier pin is back" [ "$(pin)" = 0.1.7 ]
check "the service was never recreated" hasnt "$SB/calls" "up -d"

echo "# the new version does not become healthy"
mk; STUB_BAD=0.1.8 run 0.1.8
check "rolled back" [ "$(last result)" = rolled_back ]
check "the old version runs again" [ "$(running)" = 0.1.7 ]
check "the pin is gone again (no pin before)" [ -z "$(pin)" ]
check "the service was recreated twice" count "$SB/calls" "up -d --no-deps memr" 2
check "the other lines of .env are kept" has "$SB/project/.env" MEMR_VERSION=latest

echo "# the new version never answers (stuck starting)"
mk; STUB_BAD=0.1.8 STUB_BAD_STATE=starting run 0.1.8
check "rolled back after the wait" [ "$(last result)" = rolled_back ]

echo "# neither version comes up"
mk; STUB_BAD="0.1.8 0.1.7" run 0.1.8
check "failed, and says so" [ "$(last result)" = failed ]
check "the message tells what to look at" has "$SB/updates/last.json" "docker compose logs memr"

echo "# Docker is not reachable"
mk; STUB_NO_DOCKER=1 run 0.1.8
check "the request is answered with a failure" [ "$(last result)" = failed ]
check "nothing changed" [ -z "$(pin)" ]

echo "# idle heartbeat with no request"
mk; rm -f "$SB/updates/request"
SB=$SB PATH="$SB/bin:$PATH" MEMR_UPDATES_DIR="$SB/updates" MEMR_PROJECT_DIR="$SB/project" MEMR_UPDATER_ONCE=1 $SH "$HERE/updater.sh" >/dev/null 2>&1
check "idle" [ "$(state)" = idle ]
mk; STUB_NO_DOCKER=1 SB=$SB PATH="$SB/bin:$PATH" MEMR_UPDATES_DIR="$SB/updates" MEMR_PROJECT_DIR="$SB/project" MEMR_UPDATER_ONCE=1 $SH "$HERE/updater.sh" >/dev/null 2>&1
check "no Docker: unavailable, with the reason" [ "$(state)" = unavailable ] && has "$SB/updates/status.json" "Docker socket"

echo
echo "$n checks, $fails failed"
[ "$fails" = 0 ]
