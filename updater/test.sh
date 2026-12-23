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
  mkdir -p "$SB/bin" "$SB/updates" "$SB/project" "$SB/backups"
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
  rm) exit 0 ;;
  run) [ -z "${STUB_HANDOVER_FAIL:-}" ]; exit $? ;;
  inspect)
    fmt=$3; obj=$4
    case "$fmt" in
      *com.docker.compose.project*) echo "${STUB_PROJECT:-memr}" ;;
      *Labels*) case "$obj" in
          cid-db) cat "$SB/dbrunning" 2>/dev/null ;;
          cid-*) cat "$SB/running" ;;
          *) echo "${STUB_IMAGE_LABEL:-$(cat "$SB/pulled_version")}" ;;
        esac ;;
      *Mounts*) echo "${STUB_HOST_DIR-/srv/memr}" ;;
      *Env*) case "$obj" in cid-db) echo "PG_MAJOR=${STUB_PG_OLD:-17}" ;; *) echo "PG_MAJOR=${STUB_PG_NEW:-17}" ;; esac ;;
      *.Image*) echo sha256:oldimage ;;
      *Health*)
        case "$obj" in
          cid-db) v=$(cat "$SB/dbrunning"); bad=${STUB_DB_BAD:-} ;;
          *) v=$(cat "$SB/running"); bad=${STUB_BAD:-} ;;
        esac
        case " $bad " in *" $v "*) echo "${STUB_BAD_STATE:-unhealthy}" ;; *) echo healthy ;; esac ;;
    esac ;;
  compose)
    shift
    while [ "$#" -gt 0 ]; do case "$1" in -p|--project-directory|--env-file|-f) shift 2 ;; *) break ;; esac; done
    case "$1" in
      exec) [ -f "$SB/release-compose.yaml" ] && cat "$SB/release-compose.yaml"; exit $? ;;
      ps) case "$*" in *" db"*) [ -f "$SB/dbrunning" ] && echo cid-db ;; *) echo "cid-$(cat "$SB/running")" ;; esac ;;
      run)
        case "$*" in
          *"--entrypoint sh backup"*)
            [ -z "${STUB_PRUNE_FAIL:-}" ] || exit 1
            # run --rm -T --no-deps --entrypoint sh backup -c <script> prune <keep> <since> /backups: run it on the sandbox's backups
            while [ "$1" != -c ]; do shift; done
            sh -c "$2" "$3" "$4" "$5" "$SB/backups"; exit $? ;;
          *backup*) [ -z "${STUB_BACKUP_FAIL:-}" ] || exit 1
            touch "$SB/backups/memr-new-$(date +%s).dump"; exit 0 ;;
          *init*) [ -z "${STUB_INIT_FAIL:-}" ]; exit $? ;;
        esac ;;
      up)
        [ -n "${STUB_UP_FAIL:-}" ] && exit 1
        case "$*" in
          *" db"*) [ -n "${STUB_DB_NOMOVE:-}" ] || { pin=$(grep '^MEMR_VERSION=' "$MEMR_PROJECT_DIR/.env" | tail -n1 | cut -d= -f2-); [ -n "$pin" ] && echo "$pin" > "$SB/dbrunning"; } ;;
          *) pin=$(grep '^MEMR_APP_VERSION=' "$MEMR_PROJECT_DIR/.env" | tail -n1 | cut -d= -f2-)
             [ -n "$pin" ] && echo "$pin" > "$SB/running" ;;
        esac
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
[ -z "${STUB_COSIGN_FAIL:-}" ] || { echo "Error: ${STUB_COSIGN_ERR:-no signatures found}" >&2; echo "error during command execution: x" >&2; exit 1; }
if [ "$1" = verify-attestation ]; then
  # stand-in for the provenance check: the same identity as the signature, the SLSA v1 type, and a policy that pins the statement
  img=$2; ver=$(cat "$SB/pulled_version"); args=" $* "; pol=
  while [ "$#" -gt 0 ]; do [ "$1" = --policy ] && pol=$2; shift; done
  { echo "$pol"; tr '\n\t' '  ' < "$pol"; echo; } >> "$SB/policies"   # not in calls: "Definition" would read as "init"
  [ -z "${STUB_ATT_FAIL:-}" ] || { echo "Error: no matching attestations" >&2; exit 1; }
  case $args in *" --type slsaprovenance1 "*) ;; *) exit 1 ;; esac
  case $args in *" --certificate-identity https://github.com/memr-io/memr/.github/workflows/release.yml@refs/tags/v$ver "*) ;; *) exit 1 ;; esac
  case $args in *" --certificate-oidc-issuer https://token.actions.githubusercontent.com "*) ;; *) exit 1 ;; esac
  case $pol in *.cue) ;; *) exit 1 ;; esac
  grep -q "ref: *\"refs/tags/v$ver\"" "$pol" && grep -q 'repository: *"https://github.com/memr-io/memr"' "$pol" || exit 1
  grep -q "sha256: \"${img##*@sha256:}\"" "$pol" || exit 1
  exit 0
fi
img=$2; ver=${img##*:}
id=
while [ "$#" -gt 0 ]; do [ "$1" = --certificate-identity ] && id=$2; shift; done
[ "$id" = "https://github.com/memr-io/memr/.github/workflows/release.yml@refs/tags/v$ver" ] || { echo "wrong identity $id" >&2; exit 1; }
echo "$ver" > "$SB/pulled_version"
ref=${STUB_REF:-${img%:*}}
[ -z "${STUB_REF_TAG:-}" ] || ref=$ref:$ver   # cosign 3 names the tag it was asked about
echo "[{\"critical\":{\"identity\":{\"docker-reference\":\"$ref\"},\"image\":{\"docker-manifest-digest\":\"sha256:$(printf 'a%.0s' $(seq 1 64))\"},\"type\":\"cosign container image signature\"}}]"
STUB
  chmod +x "$SB/bin/docker" "$SB/bin/cosign"
}

# run <version-in-request>: one turn of the updater
run() {
  printf '%s\n' "$1" > "$SB/updates/request"
  SB=$SB PATH="$SB/bin:$PATH" MEMR_UPDATES_DIR="$SB/updates" MEMR_PROJECT_DIR="$SB/project" \
    MEMR_BACKUP_KEEP=${KEEP-} MEMR_UPDATER_ONCE=1 MEMR_HEALTH_TIMEOUT=3 MEMR_HEALTH_STEP=1 MEMR_UPDATER_VERSION=${UPV:-unknown} \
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
check "the build provenance of the signed digest is checked" has "$SB/calls" "cosign verify-attestation ghcr.io/memr-io/memrd@sha256:aaaa"
check "...as SLSA provenance, signed by the same identity" has "$SB/calls" "verify-attestation .* --type slsaprovenance1 .* --certificate-identity https://github.com/memr-io/memr/.github/workflows/release.yml@refs/tags/v0.1.8 --certificate-oidc-issuer https://token.actions.githubusercontent.com"
check "...and the policy pins the predicate type" has "$SB/policies" 'predicateType: "https://slsa.dev/provenance/v1"'
check "...the subject (the signed digest)" has "$SB/policies" "subject: \[{digest: sha256: \"aaaa"
check "...and the workflow, repository and tag it was built from" has "$SB/policies" 'workflow: {  repository: "https://github.com/memr-io/memr"  path: *".github/workflows/release.yml"  ref: *"refs/tags/v0.1.8"'
check "the policy file is removed afterwards" [ ! -e "$(head -n1 "$SB/policies")" ]
check "order: provenance before pull" before "$SB/calls" 'cosign verify-attestation' 'docker pull'
check "order: pull before backup" before "$SB/calls" 'docker pull' 'run --rm -T backup'
check "order: backup before the schema step" before "$SB/calls" 'run --rm -T backup' 'run --rm -T --no-deps init'
check "order: schema step before the swap" before "$SB/calls" 'run --rm -T --no-deps init' 'up -d --no-deps memr'
check "only memr is recreated (db is never named)" hasnt "$SB/calls" "up -d.* db"
check "status.json says which updater wrote it" has "$SB/updates/status.json" '"updater":"unknown"'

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
check "it says why" has "$SB/updates/last.json" "could not be verified. The reason given: no signatures found"
check "all cosign said is in the log" has "$SB/out" "cosign: error during command execution"
mk; STUB_COSIGN_FAIL=1 STUB_COSIGN_ERR='getting key: Get "https://tuf-repo-cdn.sigstore.dev/13.root.json": tls: failed to verify certificate: x509: certificate signed by unknown authority' run 0.1.8
check "a network that inspects TLS: says so, and what to set" has "$SB/updates/last.json" "not trusted (x509: certificate signed by unknown authority).*VPN.*MEMR_EXTRA_CA_FILE"
check "...and status.json is still JSON" [ "$(last result)" = failed ]
mk; STUB_COSIGN_FAIL=1 STUB_COSIGN_ERR='GET https://ghcr.io/v2/x: MANIFEST_UNKNOWN: manifest unknown' run 0.1.8
check "a version that is not there: says so" has "$SB/updates/last.json" "is not published"
mk; STUB_COSIGN_FAIL=1 STUB_COSIGN_ERR='Get "https://ghcr.io/v2/": dial tcp: lookup ghcr.io: no such host' run 0.1.8
check "no network: says so" has "$SB/updates/last.json" "network could not be reached.*no such host"

echo "# a compose file from an older release"
missing() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["compose_missing"])' "$SB/updates/status.json"; }
REL="$HERE/../compose.release.yaml"
mk; cp "$REL" "$SB/release-compose.yaml"; cp "$REL" "$SB/project/compose.yaml"; run 0.1.8
check "the release's own file lacks nothing" [ -z "$(missing)" ]
mk; cp "$REL" "$SB/release-compose.yaml"; grep -v 'SSL_CERT_DIR\|extra-ca.pem' "$REL" > "$SB/project/compose.yaml"; echo "# SSL_CERT_DIR: not set" >> "$SB/project/compose.yaml"; run 0.1.8
check "names what is missing (a comment does not count)" [ "$(missing)" = "/etc/memr/extra-ca.pem, SSL_CERT_DIR" ]
check "and logs it" has "$SB/out" "from an older release. It does not have: /etc/memr/extra-ca.pem, SSL_CERT_DIR"
mk; printf '    environment:\n      MEMR_AUTH: x\n' > "$SB/release-compose.yaml"; printf '    environment:\n      - MEMR_AUTH=token\n' > "$SB/project/compose.yaml"; run 0.1.8
check "variables written as a list count" [ -z "$(missing)" ]
mk; run 0.1.8
check "a service that cannot say: no warning" [ -z "$(missing)" ]

echo "# the build provenance does not verify"
mk; STUB_ATT_FAIL=1 run 0.1.8
check "failed" [ "$(last result)" = failed ]
check "it says why" has "$SB/updates/last.json" "The reason given: no matching attestations"
check "it says it was the provenance" has "$SB/updates/last.json" "build provenance of ghcr.io/memr-io/memrd:0.1.8 could not be verified"
check "nothing was pulled, backed up or started" hasnt "$SB/calls" "docker pull" && hasnt "$SB/calls" backup
check "the old version still runs, no pin" [ "$(running)" = 0.1.7 ] && [ -z "$(pin)" ]
check "the policy file is removed afterwards" [ ! -e "$(head -n1 "$SB/policies")" ]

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

old_dumps() { # old_dumps <n>: n dumps from earlier days, oldest first
  i=1
  while [ "$i" -le "$1" ]; do touch -t "2026010${i}1200" "$SB/backups/memr-2026010$i-120000.dump"; i=$((i + 1)); done
}
dumps() { ls "$SB/backups" | grep -c '\.dump$'; }

echo "# old backups are pruned after a successful upgrade"
mk; old_dumps 7; run 0.1.8
check "done" [ "$(last result)" = done ]
check "five are kept by default" [ "$(dumps)" = 5 ]
check "the one just taken is kept" [ -n "$(ls "$SB/backups" | grep '^memr-new-')" ]
check "the oldest went, the newest old ones stay" [ ! -e "$SB/backups/memr-20260101-120000.dump" ] && [ -e "$SB/backups/memr-20260107-120000.dump" ] && [ -e "$SB/backups/memr-20260104-120000.dump" ] && [ ! -e "$SB/backups/memr-20260103-120000.dump" ]
check "pruning comes after the new version is healthy" before "$SB/calls" 'up -d --no-deps memr' 'entrypoint sh backup'
mk; old_dumps 4; KEEP=2 run 0.1.8
check "MEMR_BACKUP_KEEP=2 keeps two" [ "$(dumps)" = 2 ] && [ -e "$SB/backups/memr-20260104-120000.dump" ]
mk; old_dumps 4; KEEP=1 run 0.1.8
check "MEMR_BACKUP_KEEP=1 keeps only the one just taken" [ "$(dumps)" = 1 ] && [ -n "$(ls "$SB/backups" | grep '^memr-new-')" ]
mk; old_dumps 3; touch -t 203001011200 "$SB/backups/memr-20300101-120000.dump"; KEEP=1 run 0.1.8
check "a dump written since the backup began is never removed, even past the count" [ -n "$(ls "$SB/backups" | grep '^memr-new-')" ] && [ "$(dumps)" = 2 ]
mk; old_dumps 7; KEEP=0 run 0.1.8
check "MEMR_BACKUP_KEEP=0 keeps them all" [ "$(dumps)" = 8 ] && hasnt "$SB/calls" "entrypoint sh backup"
mk; old_dumps 7; KEEP=lots run 0.1.8
check "a value that is not a number keeps the default five" [ "$(dumps)" = 5 ]
mk; touch "$SB/backups/notes.txt"; old_dumps 7; KEEP=1 run 0.1.8
check "only memr-*.dump files are touched" [ -e "$SB/backups/notes.txt" ]
mk; old_dumps 7; STUB_PRUNE_FAIL=1 run 0.1.8
check "a pruning failure does not fail the upgrade" [ "$(last result)" = done ] && has "$SB/out" "could not prune"
mk; old_dumps 7; STUB_BAD=0.1.8 run 0.1.8
check "nothing is pruned after a rollback" [ "$(last result)" = rolled_back ] && [ "$(dumps)" = 8 ]
mk; old_dumps 7; STUB_INIT_FAIL=1 run 0.1.8
check "nothing is pruned after a failure" [ "$(dumps)" = 8 ]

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

dbv() { cat "$SB/dbrunning"; }
envv() { grep "^$1=" "$SB/project/.env" | cut -d= -f2-; }
full() { mk; echo 0.1.7 > "$SB/dbrunning"; }   # the database container exists and runs 0.1.7

echo "# a release brings the database image and the updater along"
full; UPV=0.1.7 run 0.1.8
check "result is done" [ "$(last result)" = done ]
check "the service runs 0.1.8" [ "$(running)" = 0.1.8 ]
check "the database container runs 0.1.8" [ "$(dbv)" = 0.1.8 ]
check "MEMR_VERSION is recorded in .env" [ "$(envv MEMR_VERSION)" = 0.1.8 ]
check "the database image is verified like the service's" has "$SB/calls" "cosign verify ghcr.io/memr-io/memr-postgres:0.1.8"
check "the updater image is verified like the service's" has "$SB/calls" "cosign verify ghcr.io/memr-io/memr-updater:0.1.8"
check "the database image is pulled by the signed digest" has "$SB/calls" "docker pull ghcr.io/memr-io/memr-postgres@sha256:aaaa"
check "the old database image is kept under its version" has "$SB/calls" "docker tag sha256:oldimage ghcr.io/memr-io/memr-postgres:0.1.7"
check "everything is verified before the backup" before "$SB/calls" 'cosign verify ghcr.io/memr-io/memr-updater' 'run --rm -T backup'
check "the service swaps before the database is recreated" before "$SB/calls" 'up -d --no-deps memr' 'up -d --no-deps db'
check "a helper from the new updater image replaces the updater" has "$SB/calls" "ghcr.io/memr-io/memr-updater:0.1.8 -c"
check "the helper has the updater's mounts and no more rights" has "$SB/calls" "--volumes-from .*--cap-drop ALL --cap-add DAC_OVERRIDE --security-opt no-new-privileges:true"
check "the helper gives compose the host's project path, not its own" has "$SB/calls" " /srv/memr $SB/project compose.yaml"
check "compose resolves paths against the host folder (a relative MEMR_EXTRA_CA_FILE is the person's file)" has "$SB/calls" "docker compose -p memr --project-directory /srv/memr --env-file $SB/project/.env -f $SB/project/compose.yaml up -d --no-deps memr"
check "the helper starts after the database is done" before "$SB/calls" 'up -d --no-deps db' 'docker run -d'
check "old backups are pruned before the hand-over (the helper replaces this container)" before "$SB/calls" 'entrypoint sh backup' 'docker run -d'
check "and only once" count "$SB/calls" 'entrypoint sh backup' 1
check "the database and updater images' provenance is checked too" has "$SB/calls" "verify-attestation ghcr.io/memr-io/memr-postgres@" && has "$SB/calls" "verify-attestation ghcr.io/memr-io/memr-updater@"
check "while the helper replaces it the updater says upgrading, not idle" [ "$(state)" = upgrading ]
check "status.json names the database version" has "$SB/updates/status.json" '"db":"0.1.8"'

echo "# the service is current but the database and updater are behind: a request for the running version catches them up"
full; echo 0.1.8 > "$SB/running"; UPV=0.1.7 run 0.1.8
check "result is done" [ "$(last result)" = done ]
check "the database container runs 0.1.8" [ "$(dbv)" = 0.1.8 ]
check "the service is not touched" hasnt "$SB/calls" "up -d --no-deps memr"
check "the schema step is not run again" hasnt "$SB/calls" "init"
check "the service image is not fetched again" hasnt "$SB/calls" "cosign verify ghcr.io/memr-io/memrd"
check "still backed up first" before "$SB/calls" 'run --rm -T backup' 'up -d --no-deps db'
check "the updater hands over" has "$SB/calls" "docker run -d"

echo "# the database image's provenance does not verify"
full; UPV=0.1.7 STUB_ATT_FAIL=1 run 0.1.8
check "failed, nothing changed" [ "$(last result)" = failed ] && [ "$(running)" = 0.1.7 ] && [ "$(dbv)" = 0.1.7 ] && hasnt "$SB/calls" backup

echo "# a request for the running version when nothing is behind"
full; echo 0.1.8 > "$SB/running"; echo 0.1.8 > "$SB/dbrunning"; UPV=0.1.8 run 0.1.8
check "it says so and changes nothing" [ "$(last result)" = failed ] && hasnt "$SB/calls" "up -d"

echo "# the updater only is behind"
full; echo 0.1.8 > "$SB/running"; echo 0.1.8 > "$SB/dbrunning"; UPV=0.1.7 run 0.1.8
check "done" [ "$(last result)" = done ]
check "the database container is left alone" hasnt "$SB/calls" "up -d --no-deps db"
check "the updater hands over" has "$SB/calls" "docker run -d"

echo "# the new database image does not come up healthy"
full; UPV=0.1.7 STUB_DB_BAD=0.1.8 run 0.1.8
check "the result is failed, naming the database" [ "$(last result)" = failed ] && has "$SB/updates/status.json" "database image"
check "the old database image is running again" [ "$(dbv)" = 0.1.7 ]
check "MEMR_VERSION is as it was" [ "$(envv MEMR_VERSION)" = latest ]
check "the service stays on the new version" [ "$(running)" = 0.1.8 ]
check "no hand-over after a failed database step" hasnt "$SB/calls" "docker run -d"

echo "# a different PostgreSQL major version is refused before anything changes"
full; UPV=0.1.7 STUB_PG_NEW=18 run 0.1.8
check "failed, with the reason" [ "$(last result)" = failed ] && has "$SB/updates/status.json" "PostgreSQL 18"
check "the service did not move" [ "$(running)" = 0.1.7 ]
check "no backup was needed, nothing was recreated" hasnt "$SB/calls" "up -d"

echo "# the database image's signature does not verify"
full; UPV=0.1.7 STUB_COSIGN_FAIL=1 run 0.1.8
check "failed, nothing changed" [ "$(last result)" = failed ] && [ "$(running)" = 0.1.7 ] && [ "$(dbv)" = 0.1.7 ]

echo "# the updater cannot tell where its project is on the host"
full; UPV=0.1.7 STUB_HOST_DIR= run 0.1.8
check "failed, with what to run, and no half-started helper" [ "$(last result)" = failed ] && hasnt "$SB/calls" "docker run -d"
check "compose falls back to the project directory it can see" has "$SB/calls" "--project-directory $SB/project --env-file"

echo "# the updater cannot start its helper"
full; UPV=0.1.7 STUB_HANDOVER_FAIL=1 run 0.1.8
check "failed, with what to run" [ "$(last result)" = failed ] && has "$SB/updates/status.json" "docker compose up -d updater"
check "the service and the database are on 0.1.8 all the same" [ "$(running)" = 0.1.8 ] && [ "$(dbv)" = 0.1.8 ]

echo
echo "$n checks, $fails failed"
[ "$fails" = 0 ]
