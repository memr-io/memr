# The self-hosted database

The database is **`baseline.sql`** (one file that replaces the migrations the hosted service grew; later changes are files in `db/migrations`), plus a
small compatibility prelude and a post-migration config file. Because the data rules are SQL (`save_entry`,
`search_entries`, `recent_changes`, `revert_change`, `namespace_limits`, row-level security, plan limits), running the
same SQL means the same behavior by construction. The Rust code (`crates/memr-pg`) only validates input, builds the row,
and calls those functions as the user, the way PostgREST does for hosted.

| File | Role |
|---|---|
| `prelude.sql` | Supplies what a Supabase project would: GoTrue's `auth.users` columns the migrations touch, current `auth.uid()/role()/email()/jwt()` (read `request.jwt.claims`), Storage's two tables (owned by `postgres`), the realtime publication. Makes things exist; makes no decisions |
| `apply.sh` | Prelude, then every migration in order **unchanged**, then `selfhost.sql`. Skips those marked `hosted-only` in `parity/migrations.tsv`. Reports each one. Refuses to touch `supabase_*` containers |
| `selfhost.sql` | After the migrations (also bundled into `memrd` and re-run by `memrd init`; idempotent): unschedule every hosted `memr-*` cron job; effectively unlimited write cap on the `personal` plan; a trigger so a **second user can never be created**; `selfhost.owner()` for the service's low-privilege `memr_app` role; `selfhost.embedding_claim/store/enqueue_missing`, the only way `memr_app` reaches the embedding queue (hosted gives that to `service_role`) |
| `spike.sh` | A throwaway Postgres on `127.0.0.1:54399`, container `memr-selfhost-spike`, from the `memr-postgres` image (built on demand; `MEMR_DB_IMAGE` overrides) |
| `check-image.sql` | Asserts the image provides what the migrations lean on, at hosted's versions (pgvector, pgmq, pg_cron, roles, search_path, JIT off, the pg_net stub and the early-return kick functions) |
| `test.sh` | Fresh database from the migrations, the image check, then `cargo test` with `MEMR_TEST_PG` set. `--keep` reuses the running one |
| `smoke.sql`, `revert-check.sql` | Hand-run scenarios kept as evidence |

## What was found (2026-11-30)

- 48 of 49 hosted migrations apply unchanged. The one that cannot, `connected_agents`, needs GoTrue's OAuth-server
  tables: it is the "Claude connects straight to the database host" feature, which self-hosted does not have (the relay does OAuth).
  It is classified `hosted-only`.
- The image's own `auth.uid()` reads only the old `request.jwt.claim.sub`; the prelude replaces it with the current form.
- The hosted lifecycle jobs (`memr-lifecycle`, `memr-purge`) **delete the data of lapsed plans**. Self-hosted promises
  read-only and never delete, so `selfhost.sql` removes every `memr-*` schedule. The email, embed and pictures jobs
  are harmless no-ops here (they return when the vault secrets are missing), but the Rust service does that work itself (the embedding worker already does; see the README's "Search by meaning").
- License terms are existing settings: the hosted `personal` plan is 1 seat and 1 namespace, enforced by the same database
  functions as hosted. Nothing new to maintain.
- **The database image.** The migrations create `pg_cron`, `pg_net` and `pgmq` and use `pgmq` for the embedding queue, so a stock pgvector image is not enough. They were first tested on the Supabase Postgres image (1.16 GB); `image` is now a purpose-built `memr-postgres` (89.6 MB, 36 MB to download) that passes the same migrations and tests. See [../image/README.md](../image/README.md).

## Hosted drift

New hosted migrations are caught by `parity/check.sh` (unclassified migration). Classify it, run `db/test.sh`,
and if it fails, extend `prelude.sql` (never edit the migration).
