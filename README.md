# memr (`memrd`)

Your notes, to-dos and life events on your own machine, in one Postgres database, answering MCP tools for your AI assistant and
showing them in a browser: a to-do and project tracker, a life timeline with a graph, notes, and a lane manager. One user, one
namespace. The same schema and tools run the hosted service at memr.io. Licensed AGPL-3.0-or-later.

Updates: Settings → About shows the version and whether a newer one exists (the service looks about twice a day; see
[Upgrades](#upgrades) for exactly what that contacts, and how a new version gets installed).

## Run it (Docker)

```bash
cp .env.example .env                       # set the two passwords: openssl rand -hex 24
docker compose up -d --build               # db, a one-shot init (schema, owner, token), then the service
docker compose exec memr /memrd token      # the bearer token for Claude's MCP config
curl localhost:8787/healthz                # {"status":"ok"}
docker compose logs memr | grep 'setup code'   # the one-time code for the setup page
# then open http://127.0.0.1:8787/ in a browser: the setup page asks for that code and a password, then shows the app
```

**First run.** Until a password exists every page of the app redirects to `/setup`. It asks for the one-time setup code (printed in the
service's log, or `docker compose exec memr /memrd setup-code`, so only whoever runs the service can claim it), a password of at least 10
characters (stored as an argon2id hash in the `home` volume), and then shows the address and access token for connecting an assistant. After that
`/setup` is closed and the sign-in page takes the password (the access token works there too). The same address, token and ready-made settings stay available in the app under Settings → Connect. Lost the password?
`docker compose exec memr /memrd reset-password` forgets it, signs everyone out and starts the wizard again with a new code.
Steps that need memr.io (activating the install, reaching it from your phone through the tunnel, importing from hosted) are not part of the
wizard yet.

An MCP client on this machine (Claude Desktop or Code, say) then uses `http://127.0.0.1:8787/mcp` with `Authorization: Bearer <token>`. Only
`127.0.0.1` is published. The service connects to Postgres as `memr_app`, which is not a superuser; only the one-shot
`init` holds the admin password. `./compose-smoke.sh` runs the whole stack end to end in a throwaway project.
**Backup and restore.** `docker compose run --rm backup` writes `memr-<time>.dump` (a `pg_dump`) to the `backups` volume;
copy it out with `docker compose cp` or mount the volume elsewhere, and keep the `home` volume (install key, token) too.
To restore into a fresh stack: `docker compose up -d db` (before the first `init`), then
`docker compose exec -T db pg_restore -U postgres -d postgres --clean --if-exists --no-owner < memr.dump`, then `docker compose up -d`.
(The dump and restore commands were run against a fresh `memr-postgres`: every entry came back, `memr_app` still works.)

**Export and import.** In the app: Settings → Your data downloads everything as one JSON file, or adds such a file to the
install after showing what it would add. From the command line: `docker compose exec -T memr /memrd export > memr.json` and
`docker compose exec -T memr /memrd import - < memr.json` (try `import --dry-run -` first). Import also takes a file
downloaded from the memr.io app. It only adds: an entry already there is left as it is. Ids, text and dates are kept. The
file's history is not replayed, and picture files are not in an export. This is for moving content; to move or protect a
whole install (password, token, history, pictures), use backup and restore above and keep the `home` volume.

**No sign-in (your own machine).** `MEMR_AUTH=none docker compose up -d` serves the viewer at `http://127.0.0.1:8787/` and MCP at
`http://127.0.0.1:8787/mcp` with nothing to sign in to or configure in Claude. Only requests that name this machine (`localhost`,
`127.0.0.1`, `[::1]`; others via `MEMR_ALLOWED_HOSTS`) and that come from the viewer's own address, or from no web page at all, are
answered, so a site you happen to have open cannot read or change your data. Without Docker: `memrd serve --auth none` (it refuses to
listen on anything but loopback unless you pass `--allow-open-bind`). Signing in through memr.io (OAuth) and reaching the install from
anywhere through the tunnel are the activation and relay milestones, not built yet.

## Search by meaning

Search finds an entry by what it is about, not only by its words: "learning an instrument" finds *Started piano lessons*. It is the
same search hosted memr.io has, and the same model (gte-small, 384 numbers per entry), so it ranks the same way.

- **It runs here.** The model runs inside `memrd` (about 160 MB of memory once loaded, 20 to 30 ms a query). Your text goes to no
  one: not to memr.io, not to a cloud model.
- **One download.** The first start fetches the model (65 MB, three files from huggingface.co, each checked against a checksum
  pinned in the code) into `/data/models/gte-small` (a volume, so it survives upgrades) and says so in the log. Until it is loaded,
  and if it cannot be, search is keywords only, exactly as before. Entries written meanwhile are embedded afterwards.
- **Offline installs.** Put `config.json`, `tokenizer.json` and `model.safetensors` there yourself (the names and checksums are `FILES`
  in [crates/memr-embed/src/lib.rs](crates/memr-embed/src/lib.rs)); nothing is downloaded when they match.
- **Turn it off.** `MEMR_EMBEDDINGS=off`: no download, no worker, keyword search only.

## Usage log

The service keeps a small log of how your assistant uses your notes: one row per tool call, in your own database, with the tool,
the namespace, the size of the answer, how many entries it returned, whether a search found nothing, and the ids of the entries
returned. It never stores note text, names or what was searched for. It is what a usage report is built from (which notes are read
most, which searches miss), so notes can be reorganised to be found faster. A client that sends an `Mcp-Session-Id` header gets its
calls grouped by it. **See it:** Settings > Usage shows reads per note, note size against reads, searches that found nothing, calls per visit and suggested changes (promote a small, often-read note into the core notes, split a big one, merge notes read together, retitle one found only after a missed search); your assistant gets the same from the `usage_report` tool. **Turn it off:** `MEMR_TOOL_STATS=off` (nothing is then recorded).

## Upgrades

**Looking.** On start and then about every twelve hours the service asks the public image registry (`ghcr.io`) which version tags
`memr-io/memrd` has: an anonymous token request and a tag list, so the registry sees this machine's address like any download, and
nothing else leaves (no install key, version or data). A newer release shows as a dot on Settings and in Settings → About, which also
has a "Check now" button. Apart from the one-time model download below and, once you connect this install to memr.io, the license renewal, this is the only thing the service contacts on its own.

**Installing.** The service cannot replace itself, and does not touch Docker. Installing is done by the *updater*, a small container
(one script, [updater/updater.sh](updater/updater.sh)) that is part of the published compose file and the only thing given the Docker
socket, which is root on the machine. Nothing to turn on: it starts with `docker compose up -d`. Settings → About then has an
**Upgrade now** button when a newer version exists, and an **Upgrade automatically** setting (off by default; the same upgrade, as soon as
a release is found). If you would rather install by hand, delete the `updater` service from the compose file: the page then shows the
commands to run, and nothing is installed unless you run them. An install made before the updater existed has a compose file without it:
`docker run --rm ghcr.io/memr-io/memrd compose > compose.yaml && docker compose up -d` brings it in (your `.env` and data are kept).
Installs from a clone of the repository (`compose.yaml`) have no updater.

**An updater from 0.1.8 to 0.1.11** cannot verify anything: its container is read-only and its signature checker (cosign) had no
writable place for its cache. The same command above fixes it (the new compose file sets `TUF_ROOT`), or add `TUF_ROOT: /tmp/tuf` under
the `updater` service's `environment`. Releases up to 0.1.13 were signed in two formats so that a 0.1.8 updater could still verify its
successor; from the release after that, an install still on the 0.1.8 updater needs the newer compose file (and
`docker compose pull && docker compose up -d`) before it can upgrade.

What an upgrade does, in order, and what stops it:

1. **Verify.** The image `memrd:<version>` must carry a Sigstore signature from this repository's release workflow for exactly the tag
   `v<version>` (what `cosign verify` below checks). Failing that, nothing changes. It then pulls by the *digest* the signature covers,
   not by the tag, and checks the image says it is that version. It never installs the same or an older version.
2. **Back up.** The `backup` service writes a `pg_dump` to the `backups` volume first. If that fails, nothing changes. (Old dumps are
   kept; delete them when you like.)
3. **Switch.** It records the version in `.env` as `MEMR_APP_VERSION` (so a later `docker compose up -d` agrees), runs `init` (the new
   version's database schema; the database container and its data volume are never replaced or touched otherwise), and recreates only
   the `memr` service.
4. **Check and go back.** It waits for the container's health check (`/healthz`). If the new version does not come up healthy it starts
   the previous image again (kept under its own tag), restores `.env`, and reports that it went back. The app says what happened.
   Going back restores the old *service*, not the database: if a release changed the schema in a way the old version cannot use, restore
   the backup (see Backup and restore above).

5. **The rest of the install follows.** A release is three images with one version: the service, the database (`memr-postgres`) and the
   updater. With the service healthy, the updater checks and pulls the other two the same way (signature first, by digest; before step
   2, so a bad signature changes nothing), writes `MEMR_VERSION` in `.env`, and recreates the `db` container (a few seconds; the data
   volume is not touched). If the database does not come up healthy the old image is started again, and the result says so. A new
   PostgreSQL *major* version is refused with nothing changed: that needs a dump and restore by hand. Last, a short-lived helper
   container made from the new updater image recreates the `updater` service, because a container cannot replace itself; it has the
   same mounts and no more rights than the updater, and exits when done.
   An install whose service is current but whose updater or database image is older (one upgraded before this existed) shows it in
   Settings → About ("the updater (0.1.13) still runs an older version") and **Upgrade now** (or the automatic setting) brings them up
   to date without a new release; nothing needs editing by hand if the compose file is from 0.1.8 or later. The one exception is an
   updater older than 0.1.16: it does not know this step, so once, set `MEMR_VERSION=<the version the service runs>` in `.env` and run
   `docker compose up -d` (Settings → About says so). From then on the updater keeps the whole install current.

Automatic upgrades do not retry a version that just failed; they wait for the next release (the button tries again). The updater
upgrades only the service; its own image and the database image move when you run `docker compose pull && docker compose up -d`.
With the updater, `.env` carries `MEMR_APP_VERSION`: to move the service by hand, delete that line first (or set it).
Running from a clone (`compose.yaml` builds locally) has no updater: `git pull && docker compose up -d --build`.

## Verify what you pull

Every image (the service, the database, and the updater) is signed by this repository's release workflow (Sigstore keyless signing: no key to steal; the signature names the workflow and
the tag) and has a build provenance attestation. Each release on GitHub lists the digests. To check an image before you run it:

```bash
# the signature: this exact image was built by the release workflow of this repository, from a version tag
cosign verify ghcr.io/memr-io/memrd:0.1.6 \
  --certificate-identity-regexp '^https://github.com/memr-io/memr/\.github/workflows/release\.yml@refs/tags/v' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
# the provenance: which commit and workflow run built it
gh attestation verify oci://ghcr.io/memr-io/memrd:0.1.6 --repo memr-io/memr
```

The signing format changed with cosign 3. Releases up to 0.1.8 carry the older signature only, which `cosign verify` of version 2 checks (cosign 3
no longer finds it). Newer releases carry both the Sigstore bundle (what cosign 3 checks) and, for now, the older signature, so either
version of cosign works on them. The updater itself runs cosign 3.

To run exactly what you verified, use the digest instead of a tag in your compose file (`image: ghcr.io/memr-io/memrd@sha256:...`), or set
`MEMR_VERSION=0.1.6` in `.env` to stay on one version until you choose to move. The base images and the database extensions the images
are built from are pinned by digest and commit in the Dockerfiles.

## Develop

```bash
db/test.sh                          # a fresh throwaway Postgres (needs Docker), then every Rust test and the app's browser tests
cargo test                          # without MEMR_TEST_PG the database tests skip
cd ui && npm ci && npm test         # the app's unit tests; `npm run test:e2e` drives it in Chrome against a fixture-backed client
export MEMR_DATABASE_URL='host=127.0.0.1 port=54399 user=postgres password=spike dbname=postgres'   # db/spike.sh up; db/apply.sh
cargo run -p memrd -- init          # schema, install key + token in ~/.local/share/memr (or $MEMR_HOME), the one owner
cargo run -p memrd -- serve         # http://127.0.0.1:8787: /healthz, /api/config, /mcp (bearer token: memrd token)
cargo run -p memrd -- add "Dentist" --summary "Cleaning booked"
cargo run -p memrd -- search dentist
```

| | |
|---|---|
| `crates/memr-core` | dates, kinds and validation, checked against recorded vectors (`tests/vectors`) |
| `crates/memr-pg` | the Postgres data layer: calls the schema's SQL functions as the user, applies the schema |
| `crates/memr-proto` | signed license and tunnel frames |
| `crates/memr-server` | the HTTP service as a library (axum): routes, MCP, `/api`, and the `Auth`, `Tenancy` and `Entitlements` seams a host wires |
| `crates/memrd` | the daemon and CLI that wires the self-hosted seams |
| `ui/` | the browser app, a library a host configures (data client, capabilities); `ui/README.md` |
| `db/` | the baseline schema, the compatibility prelude, self-host guards and the scripts (`db/README.md`) |
| `image/` | `memr-postgres`, the database image (`image/README.md`) |
| `Dockerfile`, `compose.yaml` | `memrd` as a small static image; the db + init + service stack |

Releases are tags named `v<version>`; they publish `ghcr.io/memr-io/memrd`, `ghcr.io/memr-io/memr-postgres` and
`ghcr.io/memr-io/memr-updater`, each for `linux/amd64` and `linux/arm64` (Apple Silicon Macs included).
