# Environment file example (`.env`)

Writing a literal `.env.example` was not possible in the environment this repository was prepared
in, so the example lives here. It is only needed for the **manual** Compose route
(`docker compose up -d --build`); the supported route, `latexws instance init`, generates an
equivalent file outside the repository (`~/.config/latexws/instances/<name>/instance.env`) for you
(see the [README](../README.md#docker-quickstart)). There are no secrets: authentication was removed
([ADR-0006](adr/ADR-0006-local-no-auth.md)).

Copy the block below to `.env` at the repository root (it is gitignored), edit the absolute
path, and run `docker compose up -d --build`. Every value can also be exported in the shell.
The same content is recorded in [ADR-0003](adr/ADR-0003-docker.md), section 5 (which still lists
the removed `BOOTSTRAP_FILE`).

Removed settings, ignored if still present in your environment: `BOOTSTRAP_FILE`,
`LATEXWS_BOOTSTRAP_FILE`, `LATEXWS_SESSION_TTL_SECONDS`, `LATEXWS_BOOTSTRAP_TOKEN_TTL_SECONDS`,
`LATEXWS_WS_MAX_CONNECTIONS_PER_PRINCIPAL`.

```dotenv
# Copy to .env (gitignored) and edit. Every value can also be exported in the shell.

# Absolute path of the directory with your LaTeX projects (bind-mounted at /workspace).
# It must already exist: Compose will not create it. The API runs as UID/GID 10001, so on Linux
# make it writable for that user. Docker Desktop and OrbStack on macOS map ownership automatically.
WORKSPACE_DIR=/absolute/path/to/your/latex-projects

# Host port on 127.0.0.1 (never published on other interfaces). Not 80/443: the proxy and the API
# match "127.0.0.1:<port>" and "localhost:<port>" exactly.
WEB_PORT=8080

# Resource limits.
WORKER_CPUS=2.0
WORKER_MEMORY=2g
WORKER_PIDS_LIMIT=128
API_CPUS=1.0
API_MEMORY=1g
API_PIDS_LIMIT=256

# API log level: DEBUG | INFO | WARNING | ERROR
LATEXWS_LOG_LEVEL=INFO
# Global caps on simultaneous WebSockets; beyond them the socket is closed with 4429
LATEXWS_WS_MAX_EVENT_CONNECTIONS=32
LATEXWS_WS_MAX_LSP_CONNECTIONS=16
# Largest project snapshot the API sends to the worker (SNAPSHOT_TOO_LARGE beyond it).
# The worker enforces its own limits (LATEXWS_MAX_SNAPSHOT_BYTES / LATEXWS_MAX_SNAPSHOT_ENTRIES,
# same defaults): raise both sides together.
LATEXWS_SNAPSHOT_MAX_BYTES=262144000
LATEXWS_SNAPSHOT_MAX_ENTRIES=10000
# Largest build log the API reads from the worker. Keep equal to the worker's
# LATEXWS_MAX_LOG_BYTES (default 4 MiB); the worker's truncation marker is allowed on top.
LATEXWS_BUILD_LOG_MAX_BYTES=4194304
# Patch proposals: lifetime of a pending or approved proposal and the period of the background
# sweep that expires overdue ones (diff text purged, proposal.changed published)
LATEXWS_PROPOSAL_TTL_SECONDS=900
LATEXWS_PROPOSAL_SWEEP_SECONDS=30
# Temporary PDFs of the library: days since a PDF was last opened until it is deleted
LATEXWS_REFERENCE_FILE_TTL_DAYS=30
```

The API reads these `LATEXWS_*` settings from its own environment. The directory with your
projects (the "projects root") is `LATEXWS_PROJECTS_ROOT` for the API; the Compose files set it to
`/workspace`, the container path of the `WORKSPACE_DIR` bind. The pre-0.3 name
`LATEXWS_WORKSPACE_DIR` is still accepted as a fallback alias (`LATEXWS_PROJECTS_ROOT` wins when
both are set). `WORKSPACE_DIR` itself (the host path in `.env`) is unchanged. `compose.yaml` forwards the
limit, proposal and WebSocket settings above to the `api` service, and the snapshot/log limits
also to the `worker` (as `LATEXWS_MAX_SNAPSHOT_BYTES`, `LATEXWS_MAX_SNAPSHOT_ENTRIES` and
`LATEXWS_MAX_LOG_BYTES`), so one value in `.env` keeps both sides in sync.
