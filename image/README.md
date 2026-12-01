# memr-postgres: the self-hosted database image

PostgreSQL 17 with exactly what the hosted memr.io migrations need. Built from the official Alpine image.

```bash
docker build -t memr-postgres:dev image
docker run -d --name memr-db -e POSTGRES_PASSWORD=change-me -v memr-data:/var/lib/postgresql/data memr-postgres:dev
```

| | Supabase Postgres (first tested on) | `memr-postgres` |
|---|---|---|
| On disk | 1.16 GB | **89.6 MB** |
| To download (compressed) | 354 MB | **36 MB** |
| The 48 applicable hosted migrations | apply unchanged | apply unchanged |
| The 33 tests, `db/check-image.sql` | pass | pass |

## What is in it

| Piece | How | Why |
|---|---|---|
| PostgreSQL 17 (official Alpine image) | base | the official entrypoint, `initdb` and upgrade conventions |
| pgvector 0.8.2 | built from source, pinned | search by meaning (`vector` type, cosine distance). Built without `-march=native`, so it runs on any CPU of the same architecture |
| pg_cron 1.6.4 (extension version `1.6`) | built from source, pinned | the hosted migrations schedule jobs; `db/selfhost.sql` removes them. Supabase labels the same schema `1.6.4` |
| pgmq 1.5.1 | pure SQL, vendored in `pgmq/` | the embedding queue that hosted write triggers feed |
| pgcrypto | PostgreSQL contrib | `digest`, `gen_random_bytes` |
| pg_net | **a stub** (`pg_net/`) | hosted calls its Edge Functions from the database; self-hosted has none. The migrations still create the extension and their kick functions check for it, but they return before any call (no vault secrets), and a call that did get through fails loudly |
| roles, schemas, privileges | `initdb/10-memr-base.sql` | what a Supabase project has underneath: `anon`, `authenticated`, `service_role`, `extensions`/`auth`/`storage`/`realtime` schemas, default privileges, `search_path` |
| the service's login role | `initdb/20-memr-app.sh` | `memr_app` (when `MEMR_APP_PASSWORD` is set): not a superuser, may only `set role authenticated`; see the design in memr |

Left out on purpose: `supabase_vault`, `pg_stat_statements`, `pgaudit`, `pgsodium`, `plpgsql_check`, PostGIS, Studio-era extras, and
PostgreSQL's JIT compiler.

## Why it is small

The stock Alpine PostgreSQL image is 298 MB, and 178 MB of that is `libLLVM`, which only the optional JIT compiler uses. A
single-user database gains nothing from JIT, so it is removed (and `jit = off`), together with the server headers needed only to
build extensions. Deleting files in a later layer would not shrink an image, so the Dockerfile prunes in one stage and copies the
result into a fresh image (`FROM scratch`), restating the base image's runtime settings (`ENV`, `ENTRYPOINT`, `VOLUME`, `STOPSIGNAL`).

## Keeping it right

- **Same versions as hosted.** `db/check-image.sql` fails if pgvector, pgmq or PostgreSQL's major version differ from what hosted
  runs. Bump the image and hosted together.
- **Base image drift.** `PG_IMAGE` is `postgres:17-alpine`, a moving tag, so a rebuild picks up PostgreSQL security releases. The
  restated settings at the bottom of the Dockerfile must match `docker inspect postgres:17-alpine`; revisit when the base changes.
  To do: pin the base by digest, rebuild on a schedule, scan for CVEs.
- **Major upgrades.** The data directory is PostgreSQL 17's. Moving to 18 means a dump and restore (or `pg_upgrade`); `pg_dump` and
  `pg_restore` are in the image.
- **Roles.** The image's superuser is `postgres`. The service switches to `authenticated` per request, so row-level security applies;
  for production use, give the service its own non-superuser login role that may `set role authenticated` (compose will do this).
- **Comparing with the old image:** `MEMR_DB_IMAGE=public.ecr.aws/supabase/postgres:17.12.0.000 MEMR_DB_ADMIN=supabase_admin db/test.sh`.
