#!/bin/sh
# Install self-hosted memr into ~/memr (or $MEMR_DIR) and start it. Needs Docker with Compose.
#   curl -fsSL https://raw.githubusercontent.com/memr-io/memr/main/install.sh | sh
# Safe to run again: it keeps your compose.yaml, .env and data.
set -eu

die() { echo "memr: $*" >&2; exit 1; }

# Everything is inside main, so a download cut off part way runs nothing.
main() {
  image=ghcr.io/memr-io/memrd
  dir=${MEMR_DIR:-$HOME/memr}

  command -v docker >/dev/null 2>&1 || die "Docker is needed: https://docs.docker.com/get-docker/"
  docker compose version >/dev/null 2>&1 || die "Docker Compose is needed: https://docs.docker.com/compose/install/"
  docker info >/dev/null 2>&1 || die "cannot reach Docker. Is it running, and may this user use it?"

  mkdir -p "$dir"
  cd "$dir"

  # New passwords would not open a database made with other ones.
  if [ ! -f .env ] && docker volume inspect memr_db >/dev/null 2>&1; then
    die "this machine already has memr data but $dir has no .env. Run again with MEMR_DIR set to the folder of that install."
  fi

  docker pull -q "$image" >/dev/null
  # Written to a temporary name first, so a failure leaves no half-made file behind.
  if [ ! -f compose.yaml ]; then
    docker run --rm "$image" compose > compose.yaml.tmp
    mv compose.yaml.tmp compose.yaml
  fi
  if [ ! -f .env ]; then
    (umask 077; docker run --rm "$image" env > .env.tmp)
    mv .env.tmp .env
  fi

  docker compose up -d </dev/null

  tries=0
  until docker compose exec -T memr /memrd healthcheck </dev/null >/dev/null 2>&1; do
    tries=$((tries + 1))
    [ "$tries" -lt 60 ] || die "it did not start. See: cd $dir && docker compose logs"
    sleep 2
  done

  port=$(docker compose port memr 8787 </dev/null)
  url="http://127.0.0.1:${port##*:}/"

  echo
  echo "memr is running. Open $url"
  if code=$(docker compose exec -T memr /memrd setup-code </dev/null 2>/dev/null); then
    echo "Setup code: $code"
  fi
  echo "Installed in $dir"
}

main "$@"
