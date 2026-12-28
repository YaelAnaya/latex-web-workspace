# Docker Deployment · v0.2.0

## 1. Topology

Personal MVP on Docker Compose, local access with no authentication ([ADR-0006](adr/ADR-0006-local-no-auth.md)): the only published port is the web proxy on `127.0.0.1:${WEB_PORT}`; the API has no published port. `web` serves compiled SPA and proxies `/api/v1/*` including WS; `api` one Uvicorn worker; `worker` Python + TeX Live, BibTeX/Biber, latexmk and SyncTeX. TexLab and Git in API. CLI and MCP on host. No DB server, Redis, Docker socket, privileged, host network or Docker-in-Docker.

| Mount | API | Worker | Web |
|---|---|---|---|
| `WORKSPACE_DIR:/workspace` bind | RW | — | — |
| `state:/state` named volume | RW | — | — |
| `artifacts:/artifacts` | RW | — | — |
| `library_files:/library-files` | RW | — | — |
| `requests:/requests` | RW | RO | — |
| `results:/results` | RO | RW | — |
| `worker_scratch:/jobs` | — | RW | — |

Separating requests/results prevents TeX from modifying API snapshots; it does not prevent a compromised worker from manipulating its own results, hence validate them and limit trust. There is no per-job isolation from other jobs on the same worker; only one active initially and trusted projects. If untrusted TeX is supported, design ephemeral per-job execution with a separate privileged supervisor, do not mount the socket in API; out of MVP scope.

## 2. Reference Compose (not tested configuration)

```yaml
services:
  web:
    build:
      context: .
      dockerfile: infra/docker/web.Dockerfile
    ports:
      - '127.0.0.1:8080:8080'
    networks: [internal]
    read_only: true
    tmpfs: [/tmp, /var/cache/nginx, /var/run]
    cap_drop: [ALL]
    security_opt: ['no-new-privileges:true']
    depends_on: [api]
  api:
    build:
      context: .
      dockerfile: infra/docker/api.Dockerfile
    networks: [internal]
    expose: ['8000']
    init: true
    read_only: true
    tmpfs: [/tmp]
    cap_drop: [ALL]
    security_opt: ['no-new-privileges:true']
    volumes:
      - type: bind
        source: ${WORKSPACE_DIR:?Set workspace directory}
        target: /workspace
        bind:
          create_host_path: false
      - state:/state
      - artifacts:/artifacts
      - library_files:/library-files
      - requests:/requests
      - results:/results:ro
  worker:
    build:
      context: .
      dockerfile: infra/docker/worker.Dockerfile
    network_mode: none
    init: true
    read_only: true
    tmpfs: [/tmp]
    cap_drop: [ALL]
    security_opt: ['no-new-privileges:true']
    cpus: 2.0
    mem_limit: 2g
    pids_limit: 128
    volumes:
      - requests:/requests:ro
      - results:/results
      - worker_scratch:/jobs
networks:
  internal:
    internal: true
volumes:
  state: {}
  artifacts: {}
  library_files: {}
  requests: {}
  results: {}
  worker_scratch: {}
```

Dockerfiles must set non-root USER, UID/GID and consistent ownership per volume and bind mount; check macOS/Windows file sharing and Linux UID. Administrative setup prepares permissions without making the runtime process root; verify that the web proxy does not require a privileged port and that temporary paths are writable. Do not assume `read_only` protects RW volumes; quotas and retention are mandatory. `internal` network and `network_mode:none` must be tested in real Compose. Web/API readiness and worker heartbeat spool; dependencies do not replace health checks. Restart policies and graceful shutdown per service; stop without removing volumes. Publish only the loopback port (`127.0.0.1:${WEB_PORT}`, never `0.0.0.0`), only for the `web` service, and keep the API on the internal network. There is no authentication, so never publish beyond loopback, add a LAN binding, a reverse proxy or a tunnel; that requires a new ADR with real authentication and TLS.

## 3. Images and development

- Multi-stage Node/pnpm build of SPA into non-root web image; Vite base `/`, history fallback only on SPA routes, API never intercepted. Host validated by the proxy (the API validates Host, Origin and Sec-Fetch-Site again in its access guard), with WS and Range forwarding, body limits, timeouts and no logging of query secrets.
- Python API/worker from base image compatible with ARM64/AMD64, digest pinned, uv export/sync locked with exact dependencies, no unnecessary compilers at runtime. TeX Live and fonts installed at image build, not at runtime; initial selection latex-base/recommended/extra, fonts, XeTeX/LuaTeX and Biber per fixtures. Document initial size/download and included packages; no `tlmgr install` from the app. Evaluate licenses and reproducibility per repository/snapshot.
- `compose.dev.yaml`: Vite hot reload, source mounts separate from user data, local proxy, API reload only in dev; keep worker isolation. Do not mount socket. E2E tests spin up an independent fixture workspace.
- `.env.example` config: WORKSPACE_DIR, WEB_PORT (if configurable, validate port and Host), build and storage limits. There are no secrets to configure. No GitHub credentials in containers.

## 4. Operations

First run, no login step:

```bash
docker compose up -d --build        # with WORKSPACE_DIR set (see env.example.md), or via `latexws instance up`
# then open http://127.0.0.1:8080
```


`instance init` records the workspace and install directories (no secret is created), verifies Docker and existing mount; `instance up` runs explicit compose build/pull, health; `instance down` keeps volumes. `doctor` verifies version, mounts, toolchain from heartbeat and fixture; the endpoint is public. Backup of source + SQLite via `latexws instance backup [--include-workspace]` (online) and `latexws instance restore` (stopped; see README "Backup, restore and upgrade"); artifacts are regenerable, drafts are not; the temporary PDFs of the library (`library_files`, [ADR-0014](adr/ADR-0014-temporary-reference-pdfs.md)) are not backed up. Restore on stopped instance and migration test. Update: backup, pull pinned release, one-shot migrations, smoke; rollback requires schema/backup compatibility. Document logs (`docker compose logs`), worker inspection, orphaned queues, permission repair and out-of-space. Do not use `down -v` except explicit deletion with irreversible warning. The application does not install Docker nor change broad permissions automatically.

## 5. Acceptance and security

Automated: `scripts/docker-smoke.sh` (also the `docker` job of `.github/workflows/ci.yml`) builds and starts the stack as the throwaway Compose project `latexws-smoke` (override with `SMOKE_PROJECT`, port with `WEB_PORT`, default 18080) on a temporary workspace holding the `thesis` and `broken` fixtures, and always removes the project (`down -v`) and the temporary directory at exit. It covers items 3 (worker network, DNS, mounts, root filesystem, UID, socket, capabilities) and 5 below except the `Access-Control-*` check on error paths, plus: health, SPA index and deep link, no-login API access, Host 421, WebSocket Origin, register/trust/build/PDF download/`Range` 206 and a failing build with its diagnostic; the API image has no TeX tools and runs TexLab. Evidence and timings: [ADR-0003](adr/ADR-0003-docker.md) section 4.1. Still manual: items 1 (other platforms, time to first PDF on a cold machine, Windows), 2, 4 and the hostile-TeX checks of item 3 (`\\write18`, `.latexmkrc`).

1. Clean install on macOS ARM64 and Linux AMD64, smoke test Windows Docker Desktop + WSL2; no host TeX. Measure image size, time to first PDF and cold start.
2. Missing mount does not accidentally create an empty directory. Paths with Unicode/spaces and external renames.
3. Worker with no network/DNS, DB/source access denied, no socket, non-root UID, read-only root filesystem, effective CPU/RAM/PID limits. TeX `\\write18` cannot execute commands, `.latexmkrc` is not loaded; validate TexLab/Git config separately.
4. Cancel build, restart worker/API, tamper with result/manifest in fixture, quota and corrupt PDF; without replacing source or last valid PDF.
5. Invalid Host (DNS rebinding), foreign Origin, `Sec-Fetch-Site: cross-site` and `same-site`, non-JSON mutation (415), WebSocket without or with a foreign Origin, no `Access-Control-*` headers; confirm only `127.0.0.1:${WEB_PORT}` is published and the API port is not reachable from the host. Security review before publishing images. Docker is not equivalent to a sandbox for hostile TeX.

References: [Compose networking](https://docs.docker.com/compose/how-tos/networking/), [Docker Engine security](https://docs.docker.com/engine/security/), [Compose services](https://docs.docker.com/reference/compose-file/services/), [OWASP Docker Security](https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html).
