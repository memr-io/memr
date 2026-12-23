# The self-hosted memr database: PostgreSQL 17 with exactly what the hosted migrations need, nothing else.
#   docker build -t memr-postgres:dev image
#
# Started from the Supabase Postgres image the migrations were first tested on (1.16 GB, 354 MB to download). This is the
# official Alpine PostgreSQL, plus
#   pgvector 0.8.2   built from source (portable: no -march=native, so it runs on any CPU of the same architecture)
#   pg_cron 1.6.4    built from source (its extension version reads 1.6: the schema is identical to Supabase's "1.6.4")
#   pgmq 1.5.1       pure SQL, vendored (image/pgmq)
#   pg_net           a stub (image/pg_net): self-hosted makes no HTTP calls from the database
# plus initdb/10-memr-base.sql (roles, schemas, privileges). pgcrypto ships with PostgreSQL. Versions match hosted memr.io:
# bump them together.
#
# Slimmed: PostgreSQL's optional JIT compiler (libLLVM, 178 MB, 60% of the stock image) is removed and JIT turned off, as is
# the build-time header tree. A single-user database does not benefit from JIT.
#
# Built in three stages because deleting files in a later layer does not shrink an image: the pruned filesystem is copied into
# a fresh image, and the base image's runtime settings are restated at the bottom. Keep them in step with the base
# (`docker inspect postgres:17-alpine`). Multi-arch: build with buildx for linux/amd64 and linux/arm64.
# The base image and both extensions are pinned: the base by digest, the extensions by the commit their release tag points to (a tag can
# be moved; the build stops if it was).
ARG PG_IMAGE=postgres:17-alpine@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325

FROM ${PG_IMAGE} AS build
ARG PGVECTOR_REF=v0.8.2
ARG PG_CRON_REF=v1.6.4
ARG PGVECTOR_COMMIT=cab9da72c04353f143bb06b42ab70a403daac64a
ARG PG_CRON_COMMIT=9490f9cc9803f75105f2f7d89839a998f011f8d8
RUN apk add --no-cache build-base git
RUN git clone --depth 1 --branch ${PGVECTOR_REF} https://github.com/pgvector/pgvector.git /src/pgvector \
 && cd /src/pgvector && test "$(git rev-parse HEAD)" = "${PGVECTOR_COMMIT}" && make with_llvm=no OPTFLAGS="" && make with_llvm=no OPTFLAGS="" install DESTDIR=/out
RUN git clone --depth 1 --branch ${PG_CRON_REF} https://github.com/citusdata/pg_cron.git /src/pg_cron \
 && cd /src/pg_cron && test "$(git rev-parse HEAD)" = "${PG_CRON_COMMIT}" && make with_llvm=no && make with_llvm=no install DESTDIR=/out

FROM ${PG_IMAGE} AS slim
# Alpine's security fixes that the pinned base does not have yet, as minimum versions; drop a line once the base ships it.
RUN apk add --no-cache 'busybox>=1.38.0-r13' 'busybox-binsh>=1.38.0-r13' 'ssl_client>=1.38.0-r13' 'krb5-libs>=1.22.5-r0'
COPY --from=build /out/ /
COPY pgmq/pgmq.control pgmq/pgmq--1.5.1.sql pg_net/pg_net.control pg_net/pg_net--0.20.4.sql /usr/local/share/postgresql/extension/
COPY initdb/ /docker-entrypoint-initdb.d/
# pg_cron must be preloaded and told its database; initdb copies this sample into the new cluster's postgresql.conf.
RUN printf "\nshared_preload_libraries = 'pg_cron'\ncron.database_name = 'postgres'\njit = off\n" >> /usr/local/share/postgresql/postgresql.conf.sample \
 && rm -rf /usr/lib/llvm* /usr/lib/libLLVM* /usr/local/lib/postgresql/llvmjit.so /usr/local/lib/postgresql/llvmjit_types.bc \
           /usr/local/lib/postgresql/bitcode /usr/local/include

FROM scratch
LABEL org.opencontainers.image.title="memr-postgres" \
      org.opencontainers.image.description="PostgreSQL 17 for self-hosted memr: pgvector, pg_cron, pgmq, pgcrypto; no JIT" \
      org.opencontainers.image.licenses="PostgreSQL"
COPY --from=slim / /
# Restated from the base image (docker inspect postgres:17-alpine).
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    GOSU_VERSION=1.20 \
    LANG=en_US.utf8 \
    PG_MAJOR=17 \
    PG_VERSION=17.12 \
    PGDATA=/var/lib/postgresql/data
VOLUME /var/lib/postgresql/data
ENTRYPOINT ["docker-entrypoint.sh"]
STOPSIGNAL SIGINT
EXPOSE 5432
CMD ["postgres"]
