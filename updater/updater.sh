#!/bin/sh
# The memr updater: the one container that may touch Docker, and the only one that ever swaps the service for a newer image.
#
# It does nothing on its own. The memr service, when a newer release exists and either "upgrade automatically" is on or a
# person pressed "Upgrade now", writes a version number into /updates/request. This script then:
#   1. checks the Sigstore signature on ghcr.io/memr-io/memrd:<version>: it must have been made by the release workflow of
#      memr-io/memr for exactly the tag v<version>, and the SLSA build provenance attested for that same digest: signed by the
#      same workflow identity, and saying the image was built by release.yml of memr-io/memr from the tag v<version>. Either
#      failing changes nothing;
#   2. pulls that exact image by the digest the signature covers (not by the tag), and keeps the running image under its
#      version tag, so it can go back;
#   3. backs the database up (the compose file's `backup` service). A failure changes nothing;
#   4. records the version in .env (MEMR_APP_VERSION), runs `init` (applies the database schema of the new version), and
#      recreates only the `memr` service on the new image. The `db` container and its data volume are never touched;
#   5. waits for the container's health check (/healthz). If it does not come up healthy, the old image is started again.
# The same request also brings the rest of the install along (a release is the service, the database image and this updater, all
# the same version): after the service is healthy on the new version the script
#   6. verified and pulled the database image and the updater image the same way (before anything was changed), then records
#      MEMR_VERSION in .env and recreates only `db` (the data volume stays; a different PostgreSQL major version is refused:
#      that needs a dump and restore by hand), going back to the old image if it does not report healthy;
#   7. starts a short-lived helper container from the new updater image that recreates the `updater` service (this container
#      cannot replace itself). The helper has the same mounts and no more rights than this one.
# After an upgrade that succeeded, older dumps in the backups volume are pruned: the newest MEMR_BACKUP_KEEP (default 5; 0 keeps
# them all) stay, and a dump written since this upgrade's backup began is never removed.
# A request for the version already running is how an install whose service is current but whose database or updater is behind
# catches up. It writes /updates/status.json (a heartbeat every few seconds, and the result of the last upgrade) for the service to show.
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
BACKUP_KEEP=${MEMR_BACKUP_KEEP:-5}
ONCE=${MEMR_UPDATER_ONCE:-}
SELF=${MEMR_UPDATER_VERSION:-unknown}
IMAGE="$REGISTRY/memrd"
DBIMAGE="$REGISTRY/memr-postgres"
UPIMAGE="$REGISTRY/memr-updater"
DBV=
HANDING=   # when the helper was started, until this container is replaced (it reports "upgrading" meanwhile, and takes no requests)
HANDVER=
BACKUP_SINCE=
PRUNED=
MISSING=       # settings the release's compose file has and this install's does not (see compose_check)
MISSING_AT=0   # when that was last looked at
# cosign keeps a cache of Sigstore's trust root under $HOME/.sigstore, and this container's filesystem is read-only: with
# nowhere to write it fails ("mkdir /root/.sigstore: read-only file system") and nothing can ever be verified. /tmp is a tmpfs.
TUF_ROOT=${TUF_ROOT:-/tmp/tuf}
export TUF_ROOT
ENVFILE="$PROJECT/.env"

log() { echo "updater: $*"; }
now() { date +%s; }
# Text that is safe inside a JSON string: printable, no quotes or backslashes, short.
clean() { printf '%s' "$1" | tr -d '\000-\037"\\' | cut -c1-600; }

atomic() { # atomic <file>  (content on stdin)
  cat > "$1.tmp" && mv "$1.tmp" "$1"
}

LAST=null
[ -f "$STATE/last.json" ] && LAST=$(cat "$STATE/last.json")

# status <idle|upgrading|unavailable> [problem]
status() {
  p=null
  [ -n "${2:-}" ] && p="\"$(clean "$2")\""
  printf '{"ts":%s,"state":"%s","updater":"%s","db":"%s","problem":%s,"compose_missing":"%s","last":%s}\n' "$(now)" "$1" "$(clean "$SELF")" "$(clean "$DBV")" "$p" "$(clean "$MISSING")" "$LAST" | atomic "$STATE/status.json"
}

# finish <done|failed|rolled_back> <version> <message>
finish() {
  LAST=$(printf '{"result":"%s","version":"%s","message":"%s","at":%s}' "$1" "$(clean "$2")" "$(clean "$3")" "$(now)")
  printf '%s\n' "$LAST" | atomic "$STATE/last.json"
  log "$1 $2: $3"
  if [ -n "$HANDING" ]; then status upgrading; else status idle; fi
}

# The compose project this container belongs to (its own label), so it finds the service however the project was named.
project_name() {
  if [ -z "$PROJECT_NAME" ]; then
    PROJECT_NAME=$(docker inspect --format '{{ index .Config.Labels "com.docker.compose.project" }}' "$(hostname)" 2>/dev/null)
    [ -n "$PROJECT_NAME" ] || PROJECT_NAME=memr
  fi
  printf '%s' "$PROJECT_NAME"
}

# The host directory mounted at $PROJECT (this container's own mount says which). Compose resolves the relative paths of the
# compose file and .env (`./:/project`, a MEMR_EXTRA_CA_FILE of ./extra-ca.pem) against the project directory, and the Docker
# daemon reads them on the host: they must mean the person's folder, not this container's /project.
HOSTDIR=
host_dir() {
  if [ -z "$HOSTDIR" ]; then
    HOSTDIR=$(docker inspect --format "{{range .Mounts}}{{if eq .Destination \"$PROJECT\"}}{{.Source}}{{end}}{{end}}" "$(hostname)" 2>/dev/null)
  fi
  printf '%s' "$HOSTDIR"
}

# compose reads the files here, but resolves paths against the host folder (or here, when that cannot be told)
dc() {
  pd=$(host_dir)
  docker compose -p "$(project_name)" --project-directory "${pd:-$PROJECT}" --env-file "$ENVFILE" -f "$PROJECT/$COMPOSE_FILE_NAME" "$@"
}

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

container() { dc ps -q "${1:-memr}" 2>/dev/null | head -n1; }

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

# wait_running <version> [service]: the service's container (memr by default) is on an image of that version, and healthy.
wait_running() {
  t=0
  while [ "$t" -lt "$HEALTH_TIMEOUT" ]; do
    id=$(container "${2:-memr}")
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

# The version the database container runs (empty when it cannot be told).
db_version() { id=$(container db); [ -n "$id" ] && label_version "$id"; }

# behind <version>: does the database image or this updater run something other than <version>? (A build without a version,
# or a database that cannot be found, is not "behind": there is nothing to compare.)
behind() {
  [ "$SELF" != unknown ] && [ "$SELF" != "$1" ] && return 0
  d=$(db_version)
  [ -n "$d" ] && [ "$d" != "$1" ] && return 0
  return 1
}

# compose_check: an upgrade replaces images and never the person's compose file, so a file from an older release can lack settings
# the running one relies on. The service carries its release's file (`memrd compose`): every variable a container is given there,
# and everything mounted under /etc/memr, should appear somewhere in this install's. MISSING gets the names that do not.
compose_keys() { # stdin: a compose file; its variable names and /etc/memr mounts, comments left out
  sed -e 's/^[[:space:]]*#.*//' -e 's/[[:space:]]#.*//' | sed -n \
    -e 's/^[[:space:]]\{1,\}\([A-Z][A-Z0-9_]*\):.*/\1/p' \
    -e 's/^[[:space:]]*-[[:space:]]*["'"'"']\{0,1\}\([A-Z][A-Z0-9_]*\)=.*/\1/p' \
    -e 's/.*:\(\/etc\/memr\/[A-Za-z0-9._-]*\).*/\1/p' | sort -u
}
compose_check() {
  [ $(( $(now) - MISSING_AT )) -ge "${MEMR_COMPOSE_CHECK_EVERY:-600}" ] || return 0
  MISSING_AT=$(now); MISSING=
  want=$(dc exec -T memr /memrd compose 2>/dev/null | compose_keys)
  [ -n "$want" ] || return 0   # the service is not up, or is too old to say
  have=$(compose_keys < "$PROJECT/$COMPOSE_FILE_NAME")
  for k in $want; do
    printf '%s\n' "$have" | grep -Fxq -- "$k" || MISSING="${MISSING:+$MISSING, }$k"
  done
  [ -z "$MISSING" ] || log "$COMPOSE_FILE_NAME is from an older release. It does not have: $MISSING"
}

# why <file>: what cosign printed when a check failed, as a sentence (the callers log all of it).
why() {
  raw=$(sed -n 's/^Error: //p' "$1" | head -n1)
  [ -n "$raw" ] || raw=$(grep -v '^[[:space:]]*$' "$1" | tail -n1)
  end=$(printf '%s' "$raw" | tail -c 200)
  case $raw in
    *tls:*x509:*) printf ' The connection was not trusted (%s). A VPN or proxy that inspects TLS does this: turn it off for the upgrade, or set MEMR_EXTRA_CA_FILE in .env to its root certificate.' "x509:${raw##*x509:}" ;;
    *MANIFEST_UNKNOWN* | *"manifest unknown"*) printf ' That version is not published (a release takes some minutes to build).' ;;
    *"dial tcp"* | *"no such host"* | *"i/o timeout"* | *"deadline exceeded"* | *"TLS handshake timeout"*) printf ' The network could not be reached: %s' "$end" ;;
    ?*) printf ' The reason given: %s' "$end" ;;
  esac
}

# fetch <image> <version>: check the Sigstore signature, pull by the digest it covers, tag that image <image>:<version>.
# On failure it sets WHY and returns 1; nothing running has been touched.
fetch() {
  img=$1; fv=$2
  log "verifying the signature on $img:$fv"
  err=$(mktemp) || { WHY="Could not write to /tmp."; return 1; }
  out=$(cosign verify "$img:$fv" \
    --certificate-identity "https://github.com/$SIGNER/.github/workflows/release.yml@refs/tags/v$fv" \
    --certificate-oidc-issuer "$ISSUER" 2>"$err") \
    || { sed 's/^/updater: cosign: /' "$err"; WHY="The signature on $img:$fv could not be verified.$(why "$err")"; rm -f "$err"; return 1; }
  rm -f "$err"
  digest=$(printf '%s' "$out" | sed -n 's/.*"docker-manifest-digest":"\(sha256:[0-9a-f]\{64\}\)".*/\1/p' | head -n1)
  [ -n "$digest" ] || { WHY="The signature did not name an image digest."; return 1; }
  # cosign 2 names the repository, cosign 3 the reference it was asked about (repository:tag): either must be our image
  ref=$(printf '%s' "$out" | sed -n 's/.*"docker-reference":"\([^"]*\)".*/\1/p' | head -n1)
  case $ref in
    "$img" | "$img:"*) ;;
    *) WHY="The signature is for a different image."; return 1 ;;
  esac
  provenance "$img" "$fv" "$digest" || return 1
  log "pulling $img@$digest"
  status upgrading
  docker pull "$img@$digest" >/dev/null 2>&1 || { WHY="Could not pull $img."; return 1; }
  [ "$(label_version "$img@$digest")" = "$fv" ] || { WHY="The image $img is not version $fv."; return 1; }
  docker tag "$img@$digest" "$img:$fv" || { WHY="Could not tag $img:$fv."; return 1; }
  return 0
}

# provenance <image> <version> <digest>: the SLSA build provenance attested for exactly that digest must be signed by the same
# identity as the image (the release workflow of $SIGNER, for the tag v<version>, through GitHub's OIDC issuer) and must say what
# the signature says: built by .github/workflows/release.yml of $SIGNER from refs/tags/v<version>, with that digest as its subject.
# The checks on the statement are a CUE policy cosign evaluates; it is written to /tmp, the one writable place here.
provenance() {
  pimg=$1; pv=$2; pd=$3
  log "verifying the build provenance of $pimg@$pd"
  pdir=$(mktemp -d) || { WHY="Could not write the provenance policy."; return 1; }
  pol="$pdir/provenance.cue"   # cosign tells the policy language by the extension
  cat > "$pol" <<CUE
predicateType: "https://slsa.dev/provenance/v1"
subject: [{digest: sha256: "${pd#sha256:}"}]
predicate: buildDefinition: externalParameters: workflow: {
	repository: "https://github.com/$SIGNER"
	path:       ".github/workflows/release.yml"
	ref:        "refs/tags/v$pv"
}
CUE
  cosign verify-attestation "$pimg@$pd" --type slsaprovenance1 --policy "$pol" \
    --certificate-identity "https://github.com/$SIGNER/.github/workflows/release.yml@refs/tags/v$pv" \
    --certificate-oidc-issuer "$ISSUER" \
    --certificate-github-workflow-repository "$SIGNER" \
    --certificate-github-workflow-ref "refs/tags/v$pv" >/dev/null 2>"$pdir/err"
  rc=$?
  [ "$rc" = 0 ] || { sed 's/^/updater: cosign: /' "$pdir/err"; WHY="The build provenance of $pimg:$pv could not be verified (it must say the image was built by the release workflow of $SIGNER from the tag v$pv).$(why "$pdir/err")"; }
  rm -rf "$pdir"
  return "$rc"
}

# Runs in the backup service's container (it has the backups volume; this one does not). $1 how many to keep, $2 the time this
# upgrade's backup began (seconds since 1970; containers share the host's clock), $3 the directory. Newest first by modification time.
PRUNE_SCRIPT='keep=$1; since=$2; n=0
ls -1t "$3" 2>/dev/null | grep "^memr-.*\.dump\$" | while IFS= read -r f; do
  n=$((n + 1))
  [ "$n" -le "$keep" ] && continue
  [ "$(stat -c %Y "$3/$f")" -ge "$since" ] && continue
  rm -f -- "$3/$f" && echo "removed $f"
done'

# prune_backups <since>: after a successful upgrade, keep the newest BACKUP_KEEP dumps. A failure here is logged, nothing more.
prune_backups() {
  [ -n "$PRUNED" ] && return 0
  PRUNED=1
  case $BACKUP_KEEP in
    '' | *[!0-9]*) log "MEMR_BACKUP_KEEP is not a number ($BACKUP_KEEP): keeping the newest 5 backups"; keep=5 ;;
    *) keep=$BACKUP_KEEP ;;
  esac
  [ "$keep" -gt 0 ] || return 0
  log "keeping the newest $keep backups"
  dc run --rm -T --no-deps --entrypoint sh backup -c "$PRUNE_SCRIPT" prune "$keep" "$1" /backups >/dev/null 2>&1 \
    || log "could not prune old backups (the upgrade itself is done)"
}

pg_major() { docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$1" 2>/dev/null | sed -n 's/^PG_MAJOR=//p' | head -n1; }

# set_pin KEY OLD: put a variable back as it was (OLD empty: remove it)
restore_env() { if [ -n "$2" ]; then set_env "$1" "$2"; else unset_env "$1"; fi; }

# bring_along <version> <db: 0|1> <updater: 0|1>: the database image, then the updater. Returns 0 and sets MSG, or 1 and sets MSG
# with what is true now (the service already runs <version>).
bring_along() {
  v=$1; mdb=$2; mup=$3
  prev_ver=$(grep "^MEMR_VERSION=" "$ENVFILE" 2>/dev/null | tail -n1 | cut -d= -f2-)
  set_env MEMR_VERSION "$v" || { MSG="Could not write .env."; return 1; }
  if [ "$mdb" = 1 ]; then
    dbcid=$(container db); dbcur=$(label_version "$dbcid")
    docker tag "$(docker inspect --format '{{.Image}}' "$dbcid" 2>/dev/null)" "$DBIMAGE:$dbcur" 2>/dev/null
    log "recreating the database container on $v"
    status upgrading
    dc up -d --no-deps db >/dev/null 2>&1
    if ! wait_running "$v" db; then
      log "the database image $v did not come up healthy, going back to $dbcur"
      restore_env MEMR_VERSION "$prev_ver"
      [ -n "$dbcur" ] && set_env MEMR_VERSION "$dbcur"
      status upgrading
      dc up -d --no-deps db >/dev/null 2>&1
      wait_running "$dbcur" db || { MSG="The database image $v did not start healthy, and neither did $dbcur after going back. Check: docker compose logs db"; return 1; }
      restore_env MEMR_VERSION "$prev_ver"
      MSG="The service runs $v, but the database image $v did not start healthy, so $dbcur is running again (the data was not touched)."
      return 1
    fi
    # the service keeps its connection pool; make sure it is well again
    wait_running "$v" || { MSG="The service did not come back healthy after the database was recreated. Check: docker compose logs memr"; return 1; }
  fi
  if [ "$mup" = 1 ]; then
    prune_backups "$BACKUP_SINCE"   # before the hand-over: the helper replaces this container a few seconds later
    hand_over "$v" || { MSG="The service and the database run $v, but this updater could not hand over to its $v image. Run: docker compose up -d updater"; return 1; }
  fi
  MSG=
  return 0
}

# This container cannot replace itself, so a helper (the new updater image, same mounts, no more rights) recreates the
# `updater` service a few seconds from now, after this one has written its result.
hand_over() {
  # `./:/project` in the compose file means the host directory the person runs compose in; from inside a container the helper
  # must give compose that host path (this container's own mount tells it), or the new updater would mount a path that is not there.
  hostdir=$(host_dir)
  [ -n "$hostdir" ] || return 1
  docker rm -f memr-updater-handover >/dev/null 2>&1
  docker run -d --rm --name memr-updater-handover --volumes-from "$(hostname)" \
    --read-only --tmpfs /tmp --cap-drop ALL --cap-add DAC_OVERRIDE --security-opt no-new-privileges:true \
    -e MEMR_COMPOSE_FILE="$COMPOSE_FILE_NAME" -e MEMR_REGISTRY="$REGISTRY" \
    --entrypoint sh "$UPIMAGE:$1" -c 'sleep 5; exec docker compose -p "$0" --project-directory "$1" --env-file "$2/.env" -f "$2/$3" up -d --no-deps updater' \
    "$(project_name)" "$hostdir" "$PROJECT" "$COMPOSE_FILE_NAME" >/dev/null 2>&1
}

upgrade() {
  v=$1
  if ! valid_version "$v"; then finish failed "$v" "That is not a release version."; return; fi
  cid=$(container)
  [ -n "$cid" ] || { finish failed "$v" "The memr service is not running, so there is nothing to upgrade."; return; }
  cur=$(label_version "$cid")
  valid_version "$cur" || { finish failed "$v" "Cannot tell which version is running."; return; }
  if [ "$v" = "$cur" ]; then
    behind "$v" || { finish failed "$v" "Everything already runs $v."; return; }
    swap=0   # the service is current; only the database image and this updater catch up
  else
    ver_gt "$v" "$cur" || { finish failed "$v" "Version $v is not newer than the running $cur."; return; }
    swap=1
  fi
  mdb=0; mup=0
  d=$(db_version)
  [ -n "$d" ] && [ "$d" != "$v" ] && mdb=1
  [ "$SELF" != unknown ] && [ "$SELF" != "$v" ] && mup=1
  status upgrading

  # everything is verified and pulled before anything is changed
  if [ "$swap" = 1 ]; then
    fetch "$IMAGE" "$v" || { finish failed "$v" "$WHY Nothing was changed."; return; }
  fi
  if [ "$mdb" = 1 ]; then
    fetch "$DBIMAGE" "$v" || { finish failed "$v" "$WHY Nothing was changed."; return; }
    oldmajor=$(pg_major "$(container db)"); newmajor=$(pg_major "$DBIMAGE:$v")
    if [ -n "$oldmajor" ] && [ "$oldmajor" != "$newmajor" ]; then
      finish failed "$v" "Version $v uses PostgreSQL $newmajor and the data is PostgreSQL $oldmajor. That needs a dump and restore by hand. Nothing was changed."; return
    fi
  fi
  if [ "$mup" = 1 ]; then
    fetch "$UPIMAGE" "$v" || { finish failed "$v" "$WHY Nothing was changed."; return; }
  fi

  if [ "$swap" = 1 ]; then
    # keep what runs now under its own version tag, so going back never needs the network
    old_image=$(docker inspect --format '{{.Image}}' "$cid" 2>/dev/null)
    docker tag "$old_image" "$IMAGE:$cur" || { finish failed "$v" "Could not keep the running image. Nothing was changed."; return; }
  fi

  log "backing the database up"
  status upgrading
  BACKUP_SINCE=$(now); PRUNED=
  dc run --rm -T backup >/dev/null 2>&1 \
    || { finish failed "$v" "The database backup failed, so nothing was changed."; return; }

  if [ "$swap" = 1 ]; then
    prev_pin=$(grep "^MEMR_APP_VERSION=" "$ENVFILE" 2>/dev/null | tail -n1 | cut -d= -f2-)
    set_env MEMR_APP_VERSION "$v" || { finish failed "$v" "Could not write .env. Nothing was changed."; return; }

    log "applying the new version's database schema"
    status upgrading
    if ! dc run --rm -T --no-deps init >/dev/null 2>&1; then
      restore_env MEMR_APP_VERSION "$prev_pin"
      finish failed "$v" "Applying the database schema failed; the old version is still running. A backup was made first."
      return
    fi

    log "starting $v"
    status upgrading
    dc up -d --no-deps memr >/dev/null 2>&1
    if ! wait_running "$v"; then
      log "$v did not come up healthy, going back to $cur"
      set_env MEMR_APP_VERSION "$cur"
      status upgrading
      dc up -d --no-deps memr >/dev/null 2>&1
      if wait_running "$cur"; then
        # the next manual `docker compose up` should follow what the person had: their pin, or the latest
        restore_env MEMR_APP_VERSION "$prev_pin"
        finish rolled_back "$v" "Version $v did not start healthy, so $cur is running again. The database was backed up first."
      else
        finish failed "$v" "Version $v did not start healthy, and neither did $cur after going back. Check: docker compose logs memr"
      fi
      return
    fi
  fi

  if [ "$mdb" = 1 ] || [ "$mup" = 1 ]; then
    if ! bring_along "$v" "$mdb" "$mup"; then finish failed "$v" "$MSG"; return; fi
  fi
  prune_backups "$BACKUP_SINCE"
  DBV=$(db_version)
  [ "$mup" = 1 ] && { HANDING=$(now); HANDVER=$v; }
  if [ "$swap" = 1 ]; then
    finish done "$v" "Upgraded from $cur to $v."
  else
    finish done "$v" "The database image and the updater now run $v too."
  fi
}

# Can this updater do its job? (Docker answers, the compose file is there, the service is found.)
ready() {
  docker info >/dev/null 2>&1 || { status unavailable "cannot reach the Docker socket"; return 1; }
  [ -f "$PROJECT/$COMPOSE_FILE_NAME" ] || { status unavailable "no $COMPOSE_FILE_NAME in the project directory"; return 1; }
  return 0
}

turn() {
  # the helper is replacing this container: nothing new starts, and the service must not ask for anything meanwhile
  if [ -n "$HANDING" ]; then
    if [ $(( $(now) - HANDING )) -gt "${MEMR_HANDOVER_WAIT:-120}" ]; then
      v=$HANDVER; HANDING=
      finish failed "$v" "The service and the database run $v, but this updater was not replaced. Run: docker compose up -d updater"
    else
      status upgrading
      return
    fi
  fi
  if [ -f "$STATE/request" ]; then
    v=$(head -n1 "$STATE/request" | tr -d '[:space:]')
    rm -f "$STATE/request"
    if ready; then upgrade "$v"; MISSING_AT=0; else finish failed "$v" "The updater could not reach Docker or the compose file. Nothing was changed."; fi
  fi
  if [ -n "$HANDING" ]; then status upgrading; elif ready; then DBV=$(db_version); compose_check; status idle; fi
}

mkdir -p "$STATE" 2>/dev/null
log "started (version $SELF), watching $STATE"
while :; do
  turn
  [ -n "$ONCE" ] && break
  sleep "$POLL"
done
