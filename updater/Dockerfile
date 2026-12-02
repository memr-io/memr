# memr-updater: the optional container that installs new releases of memrd. The build context is this directory:
#   docker build -t memr-updater updater
# It is the only container that gets the Docker socket (see updater.sh for what it does with it); the memr service never does.
# Base images are pinned by digest (the tag is only a label); Dependabot proposes new digests. cosign stays on 2.x, which checks
# the signatures the release workflow writes today (see "Verify what you pull" in the README).
FROM ghcr.io/sigstore/cosign/cosign:v3.1.6@sha256:7d08ec40d6f6fd9ced81a498c367ee6d4dd90d73218f58a791f78661bdbef769 AS cosign

FROM docker:cli@sha256:4e60c31615e83523afbb59773b25d055c0da9edcd5f80a4c6a6eebad49de1a25
LABEL org.opencontainers.image.title="memr-updater" \
      org.opencontainers.image.description="Optional updater for self-hosted memr: checks the signature on a new release, backs up, switches, and rolls back if it does not start" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later"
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
