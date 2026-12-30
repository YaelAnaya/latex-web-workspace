# ADR-0003 · Docker deployment (M1-07, FR-19)

**Status:** accepted · **Date:** 2026-12-10 · **Scope:** `compose.yaml`, `compose.dev.yaml`, `infra/docker/{api,web,worker}.Dockerfile`, `infra/proxy/`, `.dockerignore`

> **Superseded in part by [ADR-0006](ADR-0006-local-no-auth.md) (2026-12-11).** Authentication was
> removed: the `bootstrap` Compose secret, `LATEXWS_BOOTSTRAP_FILE`, `BOOTSTRAP_FILE`, the
> bootstrap/admin-token steps of the smoke test and the bearer-token WebSocket check no longer
> apply. Topology, hardening, proxy rules (loopback-only publishing, Host allowlist), limits and
> the other findings still hold. The text below is the historical record; superseded items are
> marked inline.

`docs/DOCKER_DEPLOYMENT.md` gives the topology and a reference compose that was explicitly "not a
tested configuration". This ADR records what was built from it, what changed, and the evidence from
a real run (OrbStack 29.8 on macOS arm64, Docker Compose v5.5.0, project name `latexws-smoke`).

## 1. Files

| File | Purpose |
|---|---|
| `compose.yaml` | `web`, `api`, `worker`; networks `internal` (internal: true) and `edge`; volumes `state artifacts requests results worker_scratch`; secret `bootstrap` (superseded by ADR-0006) |
| `compose.dev.yaml` | Minimal override: debug logs, smaller worker memory. Same isolation. |
| `infra/docker/api.Dockerfile` | API image (Python + uv-locked deps + git + TexLab) |
| `infra/docker/web.Dockerfile` | Node 24 + pnpm build, nginx-unprivileged runtime |
| `infra/docker/worker.Dockerfile` | Written earlier by another agent; reviewed here, unchanged (see section 3) |
| `infra/proxy/nginx.conf`, `default.conf.template`, `security-headers.inc.template` | Proxy configuration |
| `scripts/docker-smoke.sh` | Automated end-to-end smoke test of the Compose stack (section 4.1); run by the `docker` job of `.github/workflows/ci.yml` |
| `.dockerignore` | Excludes `.git`, `.data`, `node_modules`, `.venv`, `dist`, `tests`, `docs`, caches, `.env*` (except the example) |

## 2. Decisions

**Images and pinning**

- Base `python:3.13-slim-trixie` is pinned by digest in `api.Dockerfile`
  (`sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7`, the multi-arch index, so
  the same Dockerfile builds on arm64 and amd64). The uv image (`0.12.19`), `node:24-trixie-slim` and
  `nginxinc/nginx-unprivileged:1.30-alpine` are pinned by digest too. The worker Dockerfile pins the
  same Python and uv digests (final review, 2026-12-10); `--build-arg PYTHON_IMAGE=` still overrides it.
- Python dependencies: `uv sync --package latexws-api --frozen --no-dev --no-editable` into
  `/opt/venv`, then copied to the runtime stage. Only the API and contracts packages are copied into
  the builder, so a change in the worker or the web app does not invalidate the API layers. No
  compiler exists in any stage; the build fails if `gcc`, `cc`, `c++` or `make` appear.
- Node: pnpm is installed with `npm install -g pnpm@12.28.0` (matches `packageManager`), then
  `pnpm install --frozen-lockfile` from manifests only (cached layer), then `pnpm --filter
  @latexws/web build` (typecheck + Vite). Source maps are deleted from the runtime image.
- TexLab 5.26.0: fetched with BuildKit `ADD --checksum=sha256:...` for both linux architectures
  (same hashes as `scripts/fetch-texlab.sh`); the right one is selected with `uname -m`, extracted
  (single regular file, symlink rejected) and executed once to check `--version`. The first
  attempt selected the archive from `TARGETARCH` in a `FROM` line, but that build arg was empty
  with this builder, so the architecture-independent form was used.
- Non-root identity: API and worker run as `10001:10001`, nginx as `101:101`. Directories
  `/state /artifacts /requests /results /workspace` are created in the API image and
  `/requests /results /jobs` in the worker image, owned by 10001, so empty named volumes inherit
  that ownership on first use (Docker copies the image directory metadata into a new empty
  volume). No init container and no root process at runtime. This was verified, including for
  the `:ro` mounts (a read-only mount of a fresh volume still receives the owner/mode).
- The API listens on `0.0.0.0:8000` through `LATEXWS_HOST` (the existing setting, no API change). The
  port is only `expose`d on the `internal` network, which has no route out.

**Proxy (nginx)**

- `listen 8080`, UID 101, read-only root. nginx writes only to tmpfs: `/tmp`, `/var/cache/nginx`,
  `/var/run`, and `/etc/nginx/conf.d` (the image entrypoint renders `default.conf` there with
  `envsubst`, restricted to `WEB_*` variables so nginx `$vars` are untouched).
- We ship our own `nginx.conf` because the stock one uses `worker_processes auto` (15 workers on a
  15-CPU host, which would burn the 64 pid limit). It sets 2 workers, all temp paths under `/tmp`
  and gzip for text assets.
- `nginx.conf` adds `text/javascript mjs` to the MIME types: the stock `mime.types` lacks `.mjs`
  and the pdf.js worker is an ES module (found by the 2026-12-11 smoke run, section 4.1).
- Host allowlist: a `map` on `$http_host` accepts exactly `127.0.0.1:${WEB_PORT}` and
  `localhost:${WEB_PORT}`; everything else gets 421 before any location runs. The same Host and the
  browser's Origin are forwarded unchanged and the API validates them again (defense in depth).
  `LATEXWS_ALLOWED_HOSTS/ORIGINS` are derived from `WEB_PORT` in `compose.yaml`.
- `/api/` is `^~` (never reaches the SPA rules), `= /api` is 404. Static files: `/assets/` has
  `immutable` caching and a real 404 for missing files; any other path with a file extension
  that does not exist is 404; only extension-less paths fall back to `index.html` (no-cache).
- Proxying: HTTP/1.1, WebSocket `Upgrade` via the standard `map`, `proxy_buffering off`,
  `proxy_request_buffering off`, `Range` passes through untouched, `client_max_body_size 60m`,
  connect 5 s, read 300 s (the API sends WS heartbeats every 20 s), header/body timeouts 15/60 s.
  `proxy_pass` uses a variable plus `resolver 127.0.0.11` so a restarted API container (new IP) is
  picked up without reloading nginx.
- Logs: custom format using `$uri` (never `$request`/`$args`), `$request_id` is also sent to the
  API as `X-Request-Id` so the two logs correlate. nginx error log level `warn`; error lines for
  upstream failures can still contain the request line with its query string (known limitation, the
  API accepts no secret in query strings by design).
- Headers on every SPA response: CSP `default-src 'self'; script-src 'self' 'wasm-unsafe-eval';
  style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src
  'self' blob:; connect-src 'self' ws://127.0.0.1:PORT ws://localhost:PORT; object-src 'none';
  base-uri 'none'; form-action 'self'; frame-ancestors 'none'` ([ADR-0009](ADR-0009-reference-from-link.md)
  later added `https://api.crossref.org https://api.datacite.org` to `connect-src`), plus `nosniff`,
  `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, COOP/CORP `same-origin` and a
  restrictive Permissions-Policy. Reasons for the two relaxations: `style-src 'unsafe-inline'`
  because CodeMirror (style-mod) injects `<style>` and Radix/floating-ui set `style` attributes;
  `'wasm-unsafe-eval'` because pdf.js may instantiate WebAssembly (it does not allow string
  `eval`). Scripts remain `'self'` only (the built `index.html` has no inline script). `/api/`
  responses keep the API's own security headers; we do not override them.

**Compose**

- Follows the reference: `read_only`, `cap_drop: [ALL]`, `no-new-privileges`, `init`, tmpfs for
  `/tmp` (owned by the service UID), restart `unless-stopped`, `stop_grace_period 30s`. Limits:
  worker 2 CPU / 2 GB / 128 pids (overridable via `WORKER_*`), API 1 CPU / 1 GB / 256 pids, web 0.5
  CPU / 256 MB / 64 pids.
- `worker` uses `network_mode: none` and mounts only `requests:ro`, `results`, `worker_scratch`.
  `api` mounts the workspace bind (`create_host_path: false`), `state`, `artifacts`, `requests`,
  `results:ro` and the secret at `/run/secrets/bootstrap` (superseded by ADR-0006: no secret).
- `web` is attached to `internal` and to a second network `edge`. That second network is a deviation
  from the reference: a container attached only to an `internal: true` network cannot have a port
  published to the host. `edge` carries no other service. `api` has no route to the Internet
  (verified below).
- Healthchecks: API probes `/api/v1/health` with the first `LATEXWS_ALLOWED_HOSTS` entry as Host
  (the DNS-rebinding guard also applies to `/health`), web probes its own `/healthz` with an allowed
  Host, worker uses `latexws-worker health --max-age 15`. `web` waits for `api: service_healthy`.
- `name: latexws` is set in the file; the smoke test overrides it with `-p latexws-smoke`.
- Environment mapping: `LATEXWS_{WORKSPACE,STATE,ARTIFACTS,REQUESTS,RESULTS}_DIR`,
  `LATEXWS_BOOTSTRAP_FILE=/run/secrets/bootstrap` (superseded by ADR-0006), `LATEXWS_TEXLAB_PATH=/usr/local/bin/texlab`,
  `LATEXWS_ALLOWED_HOSTS`, `LATEXWS_ALLOWED_ORIGINS`, `LATEXWS_DEV_MODE=false`. The image `ENV` already
  carries the in-container defaults, so compose only repeats the ones users may care about.

**Development.** Vite hot reload is not done in Docker. The host workflow is `scripts/dev.py` when
it exists, otherwise `LATEXWS_DEV_MODE=true uv run latexws-api` (creates `.data/`, a dev bootstrap
secret (superseded by ADR-0006) and serves `/api/v1/docs`) next to `pnpm --filter @latexws/web dev` (Vite proxies `/api`, with
WebSockets, to `127.0.0.1:8000`). `compose.dev.yaml` only sets debug logs and a 1 GB worker; it keeps
worker isolation and mounts no source or socket.

## 3. Review of `worker.Dockerfile`

Consistent with the API image (same base family, UID/GID 10001, uv `--frozen --no-dev
--no-editable`, no compiler, toolchain check, `HEALTHCHECK`). The final review pinned its base and
uv images by digest, like the API image (`docker build --check` passes). Observation for later: the
apt layer installs `texlive-latex-extra` and `texlive-luatex`, which dominate the size (see below).

## 4. Verification

### 4.1 Stack without authentication (2026-12-11, `scripts/docker-smoke.sh`)

**Platform:** OrbStack on macOS arm64 (Docker Engine 29.8.2, Compose 5.5.0), project
`latexws-smoke`, `WEB_PORT=18080`, commit d16466e plus the proxy fix below. Reproduce with
`scripts/docker-smoke.sh` (needs only docker, curl and python3; `SMOKE_PROJECT`, `WEB_PORT` and
`SMOKE_BUILD_TIMEOUT` are configurable). The script copies `tests/fixtures/projects/{thesis,broken}`
into a temporary `WORKSPACE_DIR`, runs `docker compose -p latexws-smoke up -d --build --wait`,
drives the stack **only through the proxy on 127.0.0.1**, never sends a credential, and at exit
(also on failure, Ctrl-C or SIGTERM) runs `docker compose -p latexws-smoke down -v` and removes
the temporary directory. Result: **59 of 59 checks passed**.

| Area | Check | Result |
|---|---|---|
| Stack | `up -d --build --wait`; `web` published only as `127.0.0.1:PORT`; `api` has no published port | healthy in 13-30 s with a warm layer cache; loopback only |
| Proxy | `GET /api/v1/health` 200 `ready=true` (with the app Origin and without any Origin); `/healthz` 200 | ok |
| SPA | `/` serves `index.html` with CSP and `nosniff`; deep link `/projects` returns the same bytes; `/assets/missing.js` is a real 404; the pdf.js worker (`.mjs`) is served as `text/javascript` | ok (the `.mjs` type was a bug, see "Findings") |
| No login | `GET /api/v1/projects` with the app Origin and no credential: 200; no `Access-Control-*` header on API responses | ok |
| Origin / Fetch Metadata | foreign `Origin` 403; same host with another port as `Origin` 403; `Sec-Fetch-Site: cross-site` 403; `same-site` 403 | ok |
| Mutations | form-encoded `POST` 415; `text/plain` `POST` 415 | ok |
| Host allowlist | `Host: evil.example` on `/api` and on `/` 421 (nginx); `127.0.0.1:PORT+1` 421; `localhost:PORT` 200 | ok |
| WebSocket | `/projects/{id}/events` with the app Origin: 101 and a `subscribed` frame; foreign Origin: 403 on the handshake; no Origin: 403 | ok |
| Build to PDF | register `thesis` 201, trust 200, root `main.tex`, `POST /builds` 202, `succeeded` in 2-5 s; PDF through the proxy 200 `application/pdf`, `%PDF-`, 123,308 bytes, sha256 equals the artifact record; `Range: bytes=0-99` 206 with 100 bytes | ok |
| Failing build | `broken`: build `failed`; `GET /diagnostics?source=build` has an `error` at `main.tex` ("Undefined control sequence.") | ok |
| Worker isolation (`compose exec`) | `connect(1.1.1.1:53)` blocked; DNS resolution fails; no `/workspace`, no `/state`; root filesystem read-only (`EROFS`); uid:gid 10001:10001; no Docker socket; `CapEff=0`, `NoNewPrivs=1`; `/requests` not writable | ok |
| API isolation | root filesystem read-only; no outbound network (`internal` network); no Docker socket; `/results` not writable; **no `latexmk`/`pdflatex`/`xelatex`/`lualatex`**; `texlab --version` = 5.26.0 | ok |

Also run by hand on the same day (not part of the script): the README quickstart through the CLI
(`latexws instance init --install-dir .`, `instance up`, `doctor`, `project create/trust`,
`build start --wait`, `pdf download`, no login step) against an isolated configuration
directory and a second project name, and a Chromium session (Playwright) on the Docker stack:
`/` lands on `/projects` with no login, the project opens, the CodeMirror editor and the PDF
canvases render, and the console has no errors and no CSP violations after the fix below.

| Metric (same run) | Value |
|---|---|
| Cold build, `docker compose build --no-cache`, three images in parallel (pnpm cache mount warm) | 124 s |
| Warm `up -d --build --wait` (layer cache, web and api layers changed) | 13-30 s |
| Request to first PDF (thesis, warm worker) | 2-5 s |
| Whole smoke script, warm cache | 23-38 s |
| Image sizes (uncompressed) | worker 1.2 GB, api 484 MB, web 102 MB |

**Findings.** One real defect was found and fixed: nginx's stock `mime.types` has no `.mjs`, so
`assets/pdf.worker.min-*.mjs` was served as `application/octet-stream`; browsers refuse module
scripts with that type, pdf.js logged "Setting up fake worker" and the PDF pane stayed empty in
the Docker stack (the dev stack, served by Vite, was not affected). `infra/proxy/nginx.conf` now
maps `mjs` to `text/javascript`, and the smoke script asserts it. No leftover of the bootstrap
secret (environment variables, secrets, mounts) remains in `compose.yaml`, the Dockerfiles or the
proxy configuration; the CSP needed no change for the no-auth flow (`connect-src` already allows
the WebSocket origins), and the healthchecks work unchanged.

**Platform coverage.** Only OrbStack/macOS arm64 was exercised locally. The same script runs in
CI on `ubuntu-24.04` (`docker` job, linux/amd64); on Linux it makes its temporary workspace
world-writable because the API runs as uid 10001, and `chmod`s files created by the API before
removing the directory.

### 4.2 Original run (2026-12-10, with the bootstrap secret; historical)

Test inputs: a temporary workspace with a copy of `tests/fixtures/projects/thesis` and a temporary
bootstrap secret (`chmod 600`, superseded by ADR-0006), both outside the repository.

| Check | Result |
|---|---|
| `docker compose build` (cold, `--no-cache`, all three images in parallel; pnpm cache mount warm) | 1 min 17 s. First worker build with an empty cache: 1 min 12 s on its own |
| Image sizes (`docker image ls`, uncompressed) | worker 1.2 GB, api 483 MB, web 96.6 MB |
| `docker compose up -d` | api healthy after about 15 s, then web, worker healthy; all three `(healthy)` |
| `GET http://127.0.0.1:8080/api/v1/health` | `200 {"status":"ok","version":"0.2.0","ready":true}` through the proxy, with request id and API security headers |
| SPA | `GET /` serves `index.html` with CSP and the other security headers; `/projects/x/edit` 200 (history fallback); `/assets/x.js` 404; `/foo.js` 404; `/api` 404; `/api/v1/nothing` 404 (problem+json from the API, not the SPA) |
| Host allowlist | `127.0.0.1:8080` and `localhost:8080` 200; `evil.com`, `127.0.0.1:9999` 421; `localhost:8080.evil.com` 400 |
| Bootstrap (superseded by ADR-0006) | `POST /auth/bootstrap` with the secret file content 201 and an admin token |
| Doctor (admin token; superseded: doctor is now public) | `ok`; database, state/artifacts/requests dirs writable, results readable, workspace "present and writable", bootstrap secret present (superseded), **worker `state=idle` (heartbeat read from `results/_worker/heartbeat.json`)**, toolchain (biber 2.20, bibtex, latexmk 4.86, lualatex, pdflatex, synctex, xelatex), texlab "executable present" |
| Worker without network | `connect(1.1.1.1:443)` and `connect(172.17.0.1:80)`: `Network is unreachable`; resolving `api` and `example.com`: `Temporary failure in name resolution`; `/proc/net/dev` lists only `lo`; `HostConfig.NetworkMode=none` |
| Worker filesystem | `/workspace` and `/state` do not exist; `/var/run/docker.sock` absent; `touch /x` fails (read-only root); UID 10001, `CapEff=0`, `NoNewPrivs=1`, pids 128, mem 2 GB, 2 CPUs |
| API | UID 10001, `CapEff=0`, read-only root, `results` mounted `ro`, outbound `connect(1.1.1.1:443)` also unreachable (internal network); workspace bind writable by the API |
| Web | UID 101, read-only root (`touch` fails), `CapEff=0`, `NoNewPrivs=1`, 8 processes |
| Builds API through the proxy | register `thesis` (201), trust (200), `POST /builds` (202), build `succeeded` in **3.0 s**, `GET /artifacts/latest` 200, `GET .../pdf` 200 `application/pdf` 123,308 bytes starting `%PDF-`, with `Range: bytes=0-99` 206 and 100 bytes |
| WebSocket through the proxy | `WS /api/v1/projects/{id}/events` with bearer (superseded; now no credential) and allowed Origin: `subscribed` frame. With `Origin: http://evil.example`: HTTP 403 (rejected before upgrade). `POST` with a bad Origin: 403 |
| Body limit | a 70 MB `POST` is answered 413 by nginx (60 MB limit) |
| Query strings not logged | `GET /api/v1/health?secret=SUPERSECRET123`: the string appears 0 times in the web logs |
| API restart | `docker compose restart api`, health 200 again through the same proxy (DNS re-resolution works) |
| Missing workspace dir | with `WORKSPACE_DIR` pointing to a nonexistent path Compose fails with `bind source path does not exist` instead of creating it |
| `down` / `up` | `docker compose down` kept the 5 volumes; after `up -d` the registered project was still there |

Teardown: `docker compose -p latexws-smoke down -v` and the same for the throwaway
`latexws-smoke-neg` project used for the missing-mount check; no other Compose project was touched.

## 5. Known limitations and operational notes

- **Linux bind-mount ownership.** The API runs as UID 10001. On Linux the `WORKSPACE_DIR` host
  directory (and the bootstrap secret file, which is bind-mounted with its host owner and mode; superseded, no secret exists now) must
  be readable and, for the workspace, writable by UID 10001 (`chown`/ACL). On Docker Desktop and
  OrbStack for macOS the file-sharing layer maps ownership, which is why the smoke test passed
  with a `0600` secret owned by the macOS user: the file appeared as `10001:10001` inside the
  container. This mapping was observed only on OrbStack; Docker Desktop (VirtioFS/gRPC FUSE) and
  Windows/WSL2 were not tested. Compose-level `uid/gid/mode` for file secrets is not relied on.
  Files the API creates in the workspace on macOS belong to the macOS user; on Linux they belong
  to 10001.
- **Port.** `WEB_PORT` must not be 80 or 443: browsers omit the default port from `Host`, and the
  allowlists are `host:port`. The proxy and the API are generated from the same variable.
- **Upload limits.** nginx allows 60 MB, but the API's global body limit is 1 MiB
  (`LATEXWS_MAX_BODY_BYTES`, ADR-0001 section 4). Asset upload (M2-02) needs the per-route override
  in the API.
- **Docker is not a sandbox for hostile TeX.** The worker has no network, no secrets and no
  workspace access, but shares the kernel; projects must stay trusted-only (DOCKER_DEPLOYMENT section 1).
  The worker's TeX `\write18`/`.latexmkrc` behavior is checked by the worker's own tests, not here.
- **Request directory permissions.** The API's `prepare_runtime` creates `REQUESTS_DIR` with mode
  `0700`. That only works because the API and the worker share UID 10001 in the Docker images (the
  worker mounts the directory read-only, but as the same user). Running them as different users
  (for example a worker started by hand next to a containerized API) needs a shared group and a
  looser mode on that directory; this is deliberately not loosened by default.
- **Empty workspace members.** `uv.lock` lists only `api`, `contracts` and `worker`; `apps/cli`,
  `apps/mcp` and `packages/python-client` are empty directories in the repository and are not
  copied into the build stages. When they gain a `pyproject.toml`, the lockfile changes and the
  `COPY` lines of the Dockerfiles that still use `--frozen` must stay in sync.
- **Not done / next.** No multi-arch image publishing; base images are only digest-pinned where
  noted above; the automated compose test (`scripts/docker-smoke.sh`, section 4.1) runs in CI but
  its first Linux AMD64 result is whatever the `docker` job reports; Windows was not exercised
  (the Dockerfiles and the TexLab checksum for `x86_64` are in place). The smoke script does not
  cover cancel/restart/tamper scenarios (DOCKER_DEPLOYMENT section 5, items 4 and part of 2).
- **`.env.example`** (the `BOOTSTRAP_FILE` entry below is superseded by ADR-0006; see [`docs/env.example.md`](../env.example.md) for the current content). The file could not be written in this session (the tooling denied writes to
  `.env*` paths), so its intended content is kept here and, as a ready-to-copy page, in
  [`docs/env.example.md`](../env.example.md) (copy it to `.env` at the repository root):

```dotenv
# Copy to .env (gitignored) and edit. Every value can also be exported in the shell.

# Absolute path of the directory with your LaTeX projects (bind-mounted at /workspace).
# It must already exist: Compose will not create it. The API runs as UID/GID 10001, so on Linux
# make it writable for that user. Docker Desktop and OrbStack on macOS map ownership automatically.
WORKSPACE_DIR=/absolute/path/to/your/latex-projects

# (superseded by ADR-0006, do not set) Bootstrap secret file (outside the repository, mode 0600, at least 32 characters). Example:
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
```

## 6. API configuration needed

None. Everything the container needs is already configurable: `LATEXWS_HOST=0.0.0.0`, the directory
settings, `LATEXWS_BOOTSTRAP_FILE` (superseded by ADR-0006), `LATEXWS_ALLOWED_HOSTS`/`LATEXWS_ALLOWED_ORIGINS` (the proxy
forwards the browser's `Host`, so `127.0.0.1:PORT` and `localhost:PORT` must be listed, which
compose does) and `LATEXWS_TEXLAB_PATH`.
