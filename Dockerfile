# memrd, the self-hosted memr service. The build context is the repository root (the database schema in db/ is bundled into
# the binary):
#   docker build -t memrd .
# Static musl binary in an empty image: no shell, no package manager, runs as an unprivileged user.
# Base images are pinned by digest (the tag is only a label), so a rebuild gets the bytes that were reviewed. Dependabot proposes new digests.
FROM rust:1-alpine@sha256:b8769b1979dc43609b76fbdedeef1cf9eab05958d18dea18cf8a73e6f50a4ba8 AS build
RUN apk add --no-cache musl-dev
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates crates
COPY db db
COPY compose.release.yaml ./
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --release --locked -p memrd \
 && cp target/release/memrd /memrd \
 && mkdir /data /updates /scratch

# The app (app/, React Native for the web), served at / against the same-origin /api that memrd serves.
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS app
WORKDIR /src/app
COPY app/package.json app/package-lock.json ./
RUN npm ci --ignore-scripts
COPY app ./
RUN CI=1 npx expo export --platform web --output-dir /out

FROM scratch
LABEL org.opencontainers.image.title="memrd" \
      org.opencontainers.image.description="Self-hosted memr: your notes, to-dos and life events, answering MCP on your own machine" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later"
COPY --from=build /memrd /memrd
COPY --from=app /out /viewer
# The install key, the license and the bearer token live here (a volume, so they survive upgrades).
COPY --from=build --chown=10001:10001 /data /data
# Scratch space (the image has no /tmp otherwise): an import or export bundle (.zip) passes through a file here on its
# way in or out, unlinked as soon as it is made.
COPY --from=build --chown=10001:10001 /scratch /tmp
# Where upgrade requests go, when an updater container shares this directory (a volume in compose.release.yaml; the service
# uses it only when MEMR_UPDATES_DIR says so). Owned by the service's user, so a fresh volume is writable by it.
COPY --from=build --chown=10001:10001 /updates /updates
ENV MEMR_HOME=/data MEMR_LISTEN=0.0.0.0:8787 MEMR_VIEWER_DIR=/viewer
USER 10001:10001
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=10s --timeout=6s --start-period=5s --retries=3 CMD ["/memrd", "healthcheck"]
ENTRYPOINT ["/memrd"]
CMD ["serve"]
