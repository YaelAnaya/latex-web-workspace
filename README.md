# LaTeX Web Workspace

**v0.2.0 · first version · personal, local-first, self-hosted**

A LaTeX editor in the browser that also speaks to your terminal and to coding agents. Projects stay
ordinary directories of `.tex`, `.bib`, assets and `.git`; nothing is converted to a proprietary
format. Compilation runs in a Docker worker without network access. The browser, the `latexws`
CLI and the `latexws-mcp` server for agents all use the same FastAPI backend, so revisions,
trust and human approval are decided in one place. There is no login: access is local-only and
same-origin on loopback (see [Security model](#security-model)).

No cloud account, no multi-user accounts, no real-time collaboration: the MVP is one person with a
handful of trusted projects.

## Status

This is the first complete version. What has actually been run:

| Verified | How |
|---|---|
| Python suites: API 556, worker 139, CLI 159, Python client 34, MCP 53 (941 in one `uv run pytest`) | real API in-process, real worker, real `git`, real TeX Live for the build tests; no mocked HTTP |
| Web: typecheck, lint, Vitest, production build | `pnpm -r typecheck`, `pnpm -r lint`, `pnpm -r test`, `pnpm --filter @latexws/web build` |
| Docker stack | built and smoke-tested without authentication ([ADR-0006](docs/adr/ADR-0006-local-no-auth.md)) with OrbStack on macOS arm64 on 2026-12-11 ([ADR-0003](docs/adr/ADR-0003-docker.md) §4.1): health, SPA, Origin/Host/Fetch-Metadata guard, WebSocket Origin checks, build to PDF, worker without network, read-only roots, backup and restore round trip. Automated by `scripts/docker-smoke.sh`, which also runs in CI (`docker` job) |
| Browser E2E | Playwright suite in [`tests/e2e`](tests/e2e/README.md) |
| Performance (PRD §4 NFR-01–04, build times) | measured on one Mac with `pnpm --filter @latexws/e2e perf`; targets, results and method in [docs/PERFORMANCE.md](docs/PERFORMANCE.md) |

**Platforms.** Personal, non-commercial project. The only supported target is **Chrome on macOS
arm64** (host dev stack and OrbStack Docker); other browsers and operating systems are out of scope.
CI runs the API, worker, Docker smoke and Chromium E2E on Linux, since the containers are Linux anyway.

## Features

| Area | What you get |
|---|---|
| FR-01 Projects and files | Create from a minimal template or open an existing folder under the mounted root; lazy file tree with keyboard model, create/rename/delete with confirmation, tabs, save all, external-change detection; path escapes are rejected |
| FR-02 Editor | CodeMirror 6 for `.tex`, `.bib` and UTF-8 text; LaTeX and BibTeX highlighting, search/replace, undo/redo; CRLF and Unicode preserved byte for byte |
| FR-03 to FR-05 Language server | TexLab 5.26 supervised by the API for trusted projects: completion, hover, go to definition and references with location history; responses for stale document versions are dropped |
| FR-06 Builds | Manual and automatic builds (debounced, coalesced), root file and engine (`pdflatex`, `xelatex`, `lualatex`), cancellation of the whole process tree, last good PDF kept on failure |
| FR-07, FR-08 PDF and SyncTeX | pdf.js viewer (virtualized pages, zoom, search); forward sync (source to PDF) and inverse sync (Alt+click), refused when the buffer and the PDF disagree |
| FR-09 Diagnostics | LaTeX log and LSP diagnostics with filters and navigation; incremental build log |
| FR-10, FR-11 Outline and bibliography | Document outline; `.bib` listing and search, new entries without reserializing the file, `\cite` insertion |
| FR-12 Recovery | Drafts in IndexedDB and on the server, writer lease per project, session restore (tabs, positions, viewer), restore never overwrites silently |
| FR-13, FR-15 Builders | Equation builder (MathLive) and table builder, inserted as a single undoable change |
| FR-14 Git | Local Git only: init, status, diff, stage/unstage, commit with an explicit identity, history; no remotes, no destructive operations ([ADR-0005](docs/adr/ADR-0005-git-policy.md)) |
| FR-16 API | Versioned REST `/api/v1`, OpenAPI (a test fails on contract drift), WebSocket events with reconciliation, problem+json errors |
| FR-17 CLI | `latexws`: instance control, projects, files, builds, PDF, diagnostics, Git, proposals, profiles; `--json`, stable exit codes |
| FR-18 MCP | `latexws-mcp --project NAME` over stdio: 14 tools behind `--allow-*` flags (read-only by default), no exec, direct write, commit or approval tool; agent patches need human approval; Settings > Agents (MCP) generates the client config ([docs/MCP_CLIENTS.md](docs/MCP_CLIENTS.md)) |
| FR-19 Docker | Compose stack: nginx proxy, API, worker with no network; volumes for state, artifacts and spools |

## Architecture

```mermaid
flowchart TD
  B[Browser SPA] --> P[Web proxy / static SPA]
  C[CLI host] --> P
  A[Agent] -->|stdio| M[MCP host]
  M --> P
  P -->|REST + WS| API[FastAPI]
  API --> FS[(Workspace bind mount)]
  API --> DB[(SQLite)]
  API --> L[TexLab subprocess]
  API -->|write request| Q[(Request spool)]
  Q -->|read only| W[Worker without network]
  W -->|write result| R[(Result spool)]
  R -->|read only| API
  API --> CACHE[(Verified artifacts)]
```

The browser and the API share one origin on loopback; the worker has no port and no network, and
the Docker socket is never mounted. The CLI and MCP processes run on the host and talk to the
same API through the proxy. `latexws mcp serve` is an alias for `latexws-mcp`.

```text
apps/web          React 19 + TypeScript + Vite SPA (TanStack Router/Query, Zustand, Tailwind 4, shadcn/ui)
apps/api          FastAPI, SQLAlchemy 2 + Alembic on SQLite (WAL), domain / application / infrastructure / transport
apps/worker       build runner: latexmk, BibTeX/Biber, SyncTeX, PDF validation
apps/cli          latexws (Typer, Rich)
apps/mcp          latexws-mcp (official MCP Python SDK, stdio)
apps/research     pliego-research-mcp: IEEE Xplore, Scopus and Springer metadata for agents (stdio)
integrations/claude-code  global research skills for Claude Code, with installer
packages/contracts       Python DTOs and spool schema (shared by API and worker)
packages/python-client   HTTPX client used by the CLI and MCP
packages/api-client      TypeScript client generated from the OpenAPI document
infra/            Dockerfiles and nginx configuration
scripts/          dev.py launcher, fetch-texlab.sh
tests/            fixtures, e2e (Playwright), integration, security
```

## Docker quickstart

Requirements: Docker with Compose v2, Python 3.13 and [uv](https://docs.astral.sh/uv/) for the
CLI, and a browser. TeX Live is not needed on the host.

```bash
git clone <this repository> && cd latex-web-workspace
uv sync --all-packages

mkdir -p ~/latex-projects                      # latexws never creates your workspace for you
uv run latexws instance init --workspace-dir ~/latex-projects --install-dir .
uv run latexws instance up                     # builds the images, waits until healthy
uv run latexws doctor                          # API, worker, toolchain
```

Open **http://127.0.0.1:8080** directly: there is no login, no secret and no token. Then create a
project from the web UI or from the terminal:

```bash
uv run latexws project create --name paper --path paper
uv run latexws project trust --project paper   # a human decision (asks to confirm; --yes skips it)
uv run latexws build start --project paper --wait
uv run latexws pdf download --project paper -o paper.pdf
```

`instance init` needs `--install-dir` (or `LATEXWS_INSTALL_DIR`) the first time: the directory with
`compose.yaml` is never guessed from the working directory, so running `latexws` inside an
untrusted checkout cannot start that checkout's Compose file. The absolute path is remembered, and
`instance up` uses only that. It writes `instance.env` under
`~/.config/latexws/instances/default/`, outside the repository. `latexws instance status` and
`latexws instance down` stop and inspect the stack; volumes are never deleted by default.
`scripts/docker-smoke.sh` runs the whole stack end to end in a throwaway Compose project (own
temporary workspace, port 18080, removed at exit) and is the quickest way to check a change to the
images or the proxy; it needs only Docker, curl and python3. To drive
Compose by hand instead, copy the block in [docs/env.example.md](docs/env.example.md) to `.env` at
the repository root, run `docker compose up -d --build` and open `http://127.0.0.1:8080`. Only the
web proxy is published, and only on `127.0.0.1`; never change that (see Security model).

## Backup, restore and upgrade

What lives where:

| Data | Location | Backed up by |
|---|---|---|
| Your `.tex`/`.bib`/image sources | `WORKSPACE_DIR` on the host | Time Machine, Git, or `--include-workspace` |
| Projects registry, sessions, **unsaved drafts**, build history, settings | SQLite in the `state` volume | `latexws instance backup` |
| PDFs and build artifacts | `artifacts` volume | not backed up: build again |

```bash
uv run latexws instance backup                       # ~/latexws-backups/default-<UTC time>/
uv run latexws instance backup --include-workspace   # also workspace.tar.gz of your sources
```

The backup is a consistent online copy (sqlite3 backup API), so the stack can keep running. Each
backup is a new `0700` directory with `latexws.sqlite`, `manifest.json` and, optionally,
`workspace.tar.gz` (symlinks stored as links, never followed). `--to DIR` picks another parent.

Restore needs the stack stopped:

```bash
uv run latexws instance down --yes
uv run latexws instance restore ~/latexws-backups/default-20261212T220000Z
uv run latexws instance up
```

`restore` validates the file first (SQLite integrity check, a schema revision this release knows)
and only then swaps it in; the replaced database stays in the `state` volume as
`latexws.sqlite.pre-restore-<UTC time>`. It refuses a backup made by a newer release. It never
extracts `workspace.tar.gz` over your sources; it prints the `tar` command to extract it into an
empty directory instead.

**Upgrade.** Back up, update the code, rebuild. Database migrations run when the API starts.

```bash
uv run latexws instance backup --include-workspace
git pull && uv sync --all-packages
uv run latexws instance up                           # rebuilds the images; migrations run on start
```

To roll back, check out the previous commit, then `instance down`, `instance restore <the backup
taken before upgrading>` and `instance up`: an older release cannot open a database already
migrated forward.

With the development stack (`scripts/dev.py`), the database is `.data/state/latexws.sqlite`; use
`uv run latexws-api backup --output ~/latexws-dev.sqlite` and, with the stack stopped,
`uv run latexws-api restore --input ~/latexws-dev.sqlite`.

## Development quickstart

Requirements: Python 3.13, uv, Node 22+, pnpm 12, and (for real builds) a TeX Live with `latexmk`
and `synctex` on `PATH` (on macOS `/Library/TeX/texbin` is picked up automatically).

```bash
uv sync --all-packages
pnpm install --frozen-lockfile
scripts/fetch-texlab.sh                        # pinned TexLab with SHA-256 check -> .data/bin/texlab
uv run python scripts/dev.py --web             # API :8000, worker, Vite :5173
```

All state lives under `.data/` (gitignored). Open `http://127.0.0.1:5173` directly (the API listens
on `127.0.0.1:8000` and Vite proxies `/api`): there is no login. Put LaTeX projects under
`.data/workspace/<name>` and register them from the UI.

The default dev workspace is inside this repository's own Git work tree, so **`git init` from the
UI is refused there by design**. To exercise the Git features use a workspace outside any Git
repository: `uv run python scripts/dev.py --web --workspace ~/latex-dev-projects`
(`dev.py` prints a warning when the workspace is inside a repository; the underlying setting is
`LATEXWS_PROJECTS_ROOT`; the old name `LATEXWS_WORKSPACE_DIR` still works).

## Running the tests

```bash
uv run pytest                                  # every Python suite in one run (844 tests)
uv run ruff check apps packages scripts
pnpm -r typecheck && pnpm -r lint && pnpm -r test
pnpm --filter @latexws/web build
```

`uv run pytest` is configured in the root `pyproject.toml` (`testpaths`, `--import-mode=importlib`),
and each suite can also be run alone, for example `uv run pytest apps/api`. Tests that need a real
TeX Live skip themselves when `latexmk`/`synctex` are missing. Browser end-to-end tests are
described in [tests/e2e/README.md](tests/e2e/README.md).

## CLI and MCP

```bash
uv run latexws --help                          # instance, doctor, project, file, build, pdf, diagnostics, git, proposal, profile, mcp
uv run latexws project list --json             # no login: the CLI talks to http://127.0.0.1:8080
uv run latexws profile add dev --base-url http://127.0.0.1:8000 --project paper   # base URL + default project, no secret
latexws-mcp --project paper --allow-propose    # MCP server for an agent (stdio)
```

`latexws-mcp` is bound to one project and read-only by default; `--allow-propose`, `--allow-apply`,
`--allow-build`, `--allow-git-read`, `--allow-research` and `--allow-library-proposals` add tools,
and there is never an approval tool: a human
approves patches in the UI or with `latexws proposal approve`. Settings > Agents (MCP) in the web
UI shows the command and a ready-to-paste config snippet for your client. Registration for Claude
Code, Codex, Claude Desktop and generic `mcpServers` clients, the full tool list and
troubleshooting are in [docs/MCP_CLIENTS.md](docs/MCP_CLIENTS.md); the command reference is in
[docs/CLI_MCP.md](docs/CLI_MCP.md).

`pliego-research-mcp` is a second, separate server for searching the literature. It is the only
process that contacts IEEE Xplore, Scopus and Springer Nature, each one only if you set it up in Settings > Research; see
[docs/MCP_CLIENTS.md](docs/MCP_CLIENTS.md#academic-research-pliego-research-mcp).

## Security model

Projects are code: a LaTeX project can run programs, and a Git repository can name programs in its
configuration. The design assumes a **personal installation with trusted projects only**.

- **Trust is explicit.** Builds, TexLab and Git run only for projects you marked as
  trusted (an explicit human action, with a confirmation in the UI). Docker is a boundary, not a sandbox for hostile TeX: do not compile projects you do not trust.
- **The worker has no network** (`network_mode: none`), no secrets, no workspace mount, a read-only
  root, no capabilities, and pid/memory/CPU limits. It only reads request spools and writes result
  spools; the API verifies results before serving artifacts.
- **TexLab runs with an empty `PATH`**, a fixed argv, an allowlisted environment, bounded
  messages, and the API filters `workspace/executeCommand`, `applyEdit` and locations outside the project.
- **Git is neutralized** ([ADR-0005](docs/adr/ADR-0005-git-policy.md)): argv allowlist, an
  environment built from scratch, `-c` overrides for hooks, fsmonitor, filters, credential and
  pager programs, a deny-list for repository config, layout checks, no remotes.
- **Agents propose, humans apply.** MCP has no exec, no direct write and no approval tool; a
  patch becomes a proposal with a digest and a diff that a human approves in the UI or CLI, with a
  base-hash precondition. The MCP adapter is project-bound and read-only unless you enable more with
  `--allow-*` flags, and tool results mark file text and logs as untrusted data.
- **No authentication; local-only, same-origin access** ([ADR-0006](docs/adr/ADR-0006-local-no-auth.md)).
  The API listens on `127.0.0.1` in dev; in Docker only the web proxy is published, on
  `127.0.0.1:${WEB_PORT}`, and the API stays on the internal network. One middleware enforces an
  exact `Host` allowlist (DNS rebinding), an exact `Origin` and `Sec-Fetch-Site: same-origin|none`
  (cross-site pages and `<img>`/`<script>` embeds), `Content-Type: application/json` on every
  mutation (a foreign page cannot send it without a preflight, which is never answered; uploads are
  the one multipart route with a stricter origin rule), a mandatory `Origin` on WebSockets, and no
  CORS headers. There are no tokens, cookies, sessions or CSRF tokens.

**What this does not defend, stated plainly:**

- Any local process, and any other OS user on the same machine, can use the API; that is
  equivalent to being able to read and write your workspace files. The model assumes a
  single-user machine.
- **Never expose it beyond loopback**: no LAN publishing, no reverse proxy, no tunnel to the
  internet. That would need a new ADR with real authentication and TLS.
- The client identity headers (`X-Latexws-Client`, `-Label`, `-Id`) are self-declared and used only
  for audit and UX. The API's `HUMAN_REQUIRED` and proposal client checks are best-effort guard
  rails, not a boundary.
- Agent limits are **tool-surface only**: the MCP adapter's `--project` binding and `--allow-*`
  flags decide which tools an agent sees. An agent with shell access can call the HTTP API
  directly, exactly as it can edit your files on disk.

## Known limitations

- **Platforms.** Only macOS arm64 was exercised. Linux and Windows are unverified; on Linux the bind-mounted
  workspace must be readable and writable by UID/GID 10001 (the API's user) ; the macOS file-sharing
  layer maps ownership, Linux does not
  ([ADR-0003](docs/adr/ADR-0003-docker.md) §5).
- **TeX Live versions differ.** The worker image uses Debian packages (TeX Live 2024); a host
  toolchain used by the dev stack may be newer (for example 2026), so output and package availability
  can differ between `dev.py` and Docker. No `tlmgr` at runtime.
- **Git in development.** `.data/workspace` is inside this repository's `.git`, so Git init is
  refused there; use `--workspace` outside a repository. Repositories with hooks paths, filters,
  credential helpers, includes, worktrees or submodules are refused rather than partly supported.
- **LSP reads outside the project.** TexLab follows `\input{../x}` or `\bibliography{/abs}` and may
  offer completion labels or citation keys taken from those files. Locations and contents outside
  the project are never returned, and completion items that name an outside file are dropped, but
  items without a location cannot be attributed, so their labels can leak. Treat a trusted project
  as able to read what the API user can read.
- **Equation builder.** MathLive's own virtual keyboard is disabled (the dialog's palette replaces
  it). Typing, dead keys and IME composition are covered by Chromium E2E tests; the IME is driven
  through the DevTools protocol, not a physical keyboard.
- **Screen readers.** axe checks (including color contrast) run in E2E, but there has been no
  VoiceOver pass.
- **`.env.example` is missing.** It could not be written in the environment this was built in; the
  content is in [docs/env.example.md](docs/env.example.md).
- **Single process, single writer.** The event ring is in memory and reset on restart;
  one writer session per project; SQLite on a local volume. Remote or TLS deployment is out of scope.
- **File names.** Names containing invisible or formatting characters (including ZWJ/ZWNJ) are
  rejected, so some legitimate names in Persian, Indic or emoji-sequence scripts cannot be created
  through latexws.
- **Performance evidence is from one machine.** The PRD §4 latency targets were measured only on
  macOS arm64 (Apple M5 Pro) with Chromium; Firefox, WebKit, slower hardware and Docker were not
  measured. See [docs/PERFORMANCE.md](docs/PERFORMANCE.md).
- **Limits.** The API body limit is 1 MiB by default (asset upload needs a per-route override);
  `WEB_PORT` cannot be 80 or 443; the Compose `requests` directory assumes API and worker share one UID.

## Documentation

Specification: [PRD](docs/PRD.md) · [TRD](docs/TRD.md) · [App Flow](docs/APP_FLOW.md) ·
[UX/UI Design Brief](docs/UX_UI_DESIGN_BRIEF.md) · [Backend Schema](docs/BACKEND_SCHEMA.md) ·
[DDL](docs/schema.sql) · [Implementation Plan](docs/IMPLEMENTATION_PLAN.md)

Operations and clients: [CLI and MCP](docs/CLI_MCP.md) · [MCP client registration](docs/MCP_CLIENTS.md) ·
[Docker Deployment](docs/DOCKER_DEPLOYMENT.md) · [`.env` example](docs/env.example.md) ·
[Performance](docs/PERFORMANCE.md) · [Changelog](CHANGELOG.md)

Architecture decisions:

- [ADR-0001 Foundation](docs/adr/ADR-0001-foundation.md): layering, persistence, projects root, events (its auth section is superseded by ADR-0006)
- [ADR-0002 Frontend](docs/adr/ADR-0002-frontend.md): stack, grammar, LSP seam, PDF viewer, API client
- [ADR-0003 Docker](docs/adr/ADR-0003-docker.md): images, hardening, smoke-test evidence, limitations (bootstrap secret superseded by ADR-0006)
- [ADR-0004 SyncTeX rehydration](docs/adr/ADR-0004-sync-rehydration.md): sync for old builds
- [ADR-0005 Git policy](docs/adr/ADR-0005-git-policy.md): how Git runs without running project code
- [ADR-0006 Local-only access, no authentication](docs/adr/ADR-0006-local-no-auth.md): threat model, what was removed
- [ADR-0007 Projects, spaces and the reference library](docs/adr/ADR-0007-projects-workspaces-library.md): one space per project, archive and trash, the library and `pliego.bib`
- [ADR-0008 Vocabulary](docs/adr/ADR-0008-vocabulary.md): spaces, English as the source language; the terms are in the [glossary](docs/GLOSSARY.md)
- [ADR-0009 References from a link](docs/adr/ADR-0009-reference-from-link.md): paste a link or DOI to get a citation; what works, what cannot, the bookmarklet
- [ADR-0010 References are written to the library](docs/adr/ADR-0010-library-first-references.md): new entries go to the library, and a project's own `.bib` entries can be moved there
- [ADR-0013 Research sessions and the research inbox](docs/adr/ADR-0013-research-inbox.md): what an agent searched and proposed, and how a person decides
- [ADR-0015 Research automation in local files](docs/adr/ADR-0015-research-automation.md): the record of a research in its own folder, which works with Pliego closed
- [ADR-0016 Organising the library](docs/adr/ADR-0016-library-organisation.md): collections, tags, favourites and reading state, apart from BibTeX
- [ADR-0017 Reader and annotations](docs/adr/ADR-0017-reader-annotations.md): notes that outlive the temporary PDF
- [ADR-0018 Reviews, evidence and gaps](docs/adr/ADR-0018-research-findings.md): agents propose them, a person decides
- [Research: design](docs/RESEARCH.md), [plan](docs/RESEARCH_PLAN.md) and [guide in Spanish](docs/CLAUDE_RESEARCH_GUIDE.md)
