# memr

Your notes, to-dos and life events on your own machine, shared with your AI assistant over MCP and browsable as a web app.
The self-hosted version of [memr.io](https://memr.io).

## Install

With [Docker](https://docs.docker.com/get-docker/) running (macOS or Linux; on Windows, use WSL):

```bash
curl -fsSL https://raw.githubusercontent.com/memr-io/memr/main/install.sh | sh
```

Open the address it prints, enter the setup code and choose a password. The app then shows how to connect your assistant.

It installs into `~/memr` and listens on this machine only. New versions appear in the app under Settings → About.

## Back up

In `~/memr`, save a database dump, then copy it out (use the file name the first command lists):

```bash
docker compose run --rm backup
docker compose run --rm -T --entrypoint cat backup /backups/memr-DATE.dump > memr.dump
```

To restore it, which **replaces the current database**:

```bash
docker compose down
docker volume rm memr_db
docker compose up -d --wait db
docker compose exec -T db pg_restore -U postgres -d postgres --clean --if-exists --no-owner < memr.dump
docker compose up -d
```

To only move your notes, use Settings → Your data instead.

## Settings

Add any of these to `~/memr/.env`, then run `docker compose up -d`.

| setting | effect |
|---|---|
| `MEMR_PORT=8787` | port to listen on |
| `MEMR_AUTH=none` | no sign-in (your own machine only) |
| `MEMR_EMBEDDINGS=off` | keyword search only, no model download |
| `MEMR_TOOL_STATS=off` | no usage log |
| `MEMR_LOG=warn` | log only slow and failed calls (default `info`: also one line per MCP call; `debug`: every app request too, with timings) |
| `MEMR_SLOW_MS=2000` | a call slower than this is logged as `SLOW`, with where its time went |
| `MEMR_DB_POOL=4` | database connections the service may hold at once |
| `MEMR_EXTRA_CA_FILE=./extra-ca.pem` | also trust this certificate authority (PEM) for connections out, for a network that inspects TLS such as a company VPN; Mozilla's list is still trusted |

## Logs

`docker compose logs -f memr` in `~/memr` shows what the service is doing. Each MCP call is one line:

```text
mcp req=3f9a1c2e tool=search session=1c0e77a2 ms=84 ok
mcp req=77b0d1aa tool=update session=1c0e77a2 ms=31 refused="not found"
mcp req=0c4e9b12 tool=search session=1c0e77a2 ms=6120 ok SLOW phases=db_acquire:5890,resolve:4,embed:180,handle:226 pool=size:4,in_use:4,idle:0,waiting:2
```

`refused` is an answer the assistant was meant to read (bad arguments, not found); `error` is a failure on this side, and a
database error inside the call is logged on its own line with the same `req=`. A slow or failed call also lists its phases in
milliseconds (`db_acquire` waiting for a database connection, `resolve`, `embed` turning a search into a vector, `handle` the
tool itself, `stats` the usage log) and the connection pool. A call whose client gave up first ends in `error="cancelled: ..."`.
`docker compose logs memr | grep -E 'SLOW|error'` picks out the trouble. Lines never contain what your notes say.

To give this install its own name (shown as the app's title instead of "memr"), use Settings → About in the app.

## Privacy

Your notes stay in your database. On its own, the service checks `ghcr.io` for new versions and downloads its search model
from `huggingface.co` once. If you connect it to memr.io, it also renews its license. The usage log stays local and holds no note text.

## Develop

```bash
db/test.sh      # needs Docker
```

To run from source: copy `.env.example` to `.env`, set both passwords, then `docker compose up -d --build`.

## License

[AGPL-3.0-or-later](LICENSE)
