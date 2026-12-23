# memr-updater: the optional container that installs new releases of memrd. The build context is this directory:
#   docker build -t memr-updater updater
# It is the only container that gets the Docker socket (see updater.sh for what it does with it); the memr service never does.
# Base images are pinned by digest (the tag is only a label); Dependabot proposes new digests. cosign is 3.x, which checks
# the Sigstore bundles the release workflow writes (each GitHub release says how to check them).
FROM ghcr.io/sigstore/cosign/cosign:v3.1.7@sha256:14c59b6bf8c81a92558aef3628978860e0ca4997797cff8d1bb363d61266134d AS cosign

FROM docker:cli@sha256:cc8dfc3346c62e18fef4a763004e6a4a09edbe23c2796b5a531bc416fea27439
LABEL org.opencontainers.image.title="memr-updater" \
      org.opencontainers.image.description="Optional updater for self-hosted memr: checks the signature on a new release, backs up, switches, and rolls back if it does not start" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later"
# Alpine's security fixes that the pinned base does not have yet, as minimum versions; drop a line once the base ships it.
RUN apk add --no-cache 'busybox>=1.38.0-r13' 'busybox-binsh>=1.38.0-r13' 'ssl_client>=1.38.0-r13' \
# The updater pulls images and never builds one, so the build plugin only adds code to patch.
 && rm /usr/local/libexec/docker/cli-plugins/docker-buildx
COPY --from=cosign /ko-app/cosign /usr/local/bin/cosign
COPY updater.sh /usr/local/bin/memr-updater
# The directory shared with the service (a volume in compose). It exists here, owned by the service's user, so the volume is
# writable by the service whichever container Docker creates it for first.
RUN mkdir /updates && chown 10001:10001 /updates
ARG VERSION=unknown
ENV MEMR_UPDATER_VERSION=$VERSION
# Alive when the heartbeat in status.json is fresh.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ts=$(sed -n 's/.*"ts":\([0-9]*\).*/\1/p' /updates/status.json 2>/dev/null) && [ $(( $(date +%s) - ts )) -lt 90 ]
ENTRYPOINT ["/usr/local/bin/memr-updater"]
