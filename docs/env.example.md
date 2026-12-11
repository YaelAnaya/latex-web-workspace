# Environment file example (`.env`)

Writing a literal `.env.example` was not possible in the environment this repository was prepared
in, so the example lives here. It is only needed for the **manual** Compose route
(`docker compose up -d --build`); the supported route, `latexws instance init`, generates an
equivalent file outside the repository (`~/.config/latexws/instances/<name>/instance.env`) and a
bootstrap secret for you (see the [README](../README.md#docker-quickstart)).

Copy the block below to `.env` at the repository root (it is gitignored), edit the two absolute
paths, and run `docker compose up -d --build`. Every value can also be exported in the shell.
The same content is recorded in [ADR-0003](adr/ADR-0003-docker.md), section 5.

```dotenv
# Copy to .env (gitignored) and edit. Every value can also be exported in the shell.

# Absolute path of the directory with your LaTeX projects (bind-mounted at /workspace).
# It must already exist: Compose will not create it. The API runs as UID/GID 10001, so on Linux
# make it writable for that user. Docker Desktop and OrbStack on macOS map ownership automatically.
WORKSPACE_DIR=/absolute/path/to/your/latex-projects

# Bootstrap secret file (outside the repository, mode 0600, at least 32 characters). Example:
#   install -d -m 700 ~/.config/latexws
#   (umask 077; python3 -c 'import secrets; print(secrets.token_urlsafe(48))' > ~/.config/latexws/bootstrap.secret)
BOOTSTRAP_FILE=/absolute/path/to/bootstrap.secret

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
# Max simultaneous WebSockets (events, LSP) per principal
LATEXWS_WS_MAX_CONNECTIONS_PER_PRINCIPAL=8
```
