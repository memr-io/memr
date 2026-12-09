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
| `MEMR_EXTRA_CA_FILE=./extra-ca.pem` | also trust this certificate authority (PEM) for connections out, for a network that inspects TLS such as a company VPN; Mozilla's list is still trusted |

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
