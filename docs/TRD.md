# Technical Requirements Document

**v0.2.0 · proposed architecture · replaces native version**

## 1. Decisions and limits

| ADR | Decision | Rationale and revisit condition |
|---|---|---|
| 01 | SPA React + FastAPI, REST/OpenAPI + WS | No SSR or OS dependency; one shared contract. |
| 02 | Modular monolith, one API process | SQLite, local locks and simple LSP; scale only after measuring. Do not run multiple replicas. |
| 03 | Filesystem authoritative, DB for metadata | Portability; editing from an external IDE is possible. |
| 04 | Worker without network, durable queue in SQLite and spool | Separate TeX execution from the API, no Docker socket or broker. |
| 05 | CLI and MCP as HTTP adapters | Same API rules, no domain duplication. MCP stdio first. |
| 06 | Explicit workspace root and projects inside it | The browser has no arbitrary access to the host. |
| 07 | Trusted projects only | Docker and TeX flags are not a guarantee against hostile code. |
| 08 | Build from saved snapshot, not buffers | Reproducible results, traceable SyncTeX and conflicts. |
| 09 | One UI writer per project, optimistic concurrency for CLI/MCP | No CRDT or collaboration; external changes are detected and not blindly overwritten. |
| 10 | PDF and SyncTeX per immutable build | Keep last valid; prevent mixing artifacts and source. |

## 2. Layers and dependencies

- `domain`: entities, policies, errors and ports; no FastAPI, SQLAlchemy, subprocess or HTTPX.
- `application`: use cases `RegisterProject`, `SaveDocument`, `ApplyProposal`, `EnqueueBuild`, `ResolveSync`, `StageFiles`; validates revisions, trust and the human-operation guard rails; locks and unit of work; publishes events after commit.
- `infrastructure`: SQLAlchemy repositories, filesystem, watcher, spool, TexLab, Git, filesystem cache; processes with asyncio and blocking operations in a bounded threadpool.
- `transport`: HTTP routes, DTOs, WS handlers, the access guard middleware, errors and dependency composition. No business logic in endpoints.
- `worker`: consumes versioned manifest, validates, materializes in scratch, runs toolchain, returns results; does not import API, no DB, no credentials.
- `python-client`: client identity headers, DTO serialization, timeouts and errors; CLI and MCP do not import repositories. `contracts` contains Pydantic models of requests/responses and events, not infrastructure.
- `web`: feature modules `projects`, `editor`, `build`, `viewer`, `outline`, `bibliography`, `git`, `integrations` (Settings > Agents (MCP) panel), `recovery`; TanStack Router routes, loaders delegate to QueryClient, queries keyed by project and revision, mutations with selective invalidation. Zustand only for layout/selection/connection; CodeMirror owns buffer/undo; do not duplicate text in Query. Use subscriptions with cleanup and `useSyncExternalStore` where appropriate; do not synchronize derived state with unnecessary effects.

```mermaid
flowchart LR
  Web[React SPA] --> Transport[FastAPI transport]
  CLI[Typer] --> Client[Python HTTP client]
  MCP[MCP stdio] --> Client
  Client --> Transport
  Transport --> Use[Application use cases]
  Use --> Domain[Domain + ports]
  Infra[Infrastructure adapters] --> Domain
  Use --> Infra
  Infra --> DB[(SQLite)]
  Infra --> FS[(Filesystem)]
  Infra --> LSP[TexLab]
  Infra --> Spool[(Spool)]
  Spool --> Worker[Worker]
```

## 3. Filesystem, concurrency and recovery

Mount host `WORKSPACE_DIR` at `/workspace` RW, API only. Register only non-nested, non-duplicate subdirectories, identified by UUID and server-relative path; forbid `..`, absolute paths, NUL, symlinks/junctions and reserved hidden components (`.git`, `.latexws`); validate realpath, containment, permissions and type. Use directory-descriptor traversal and `O_NOFOLLOW` where available in Linux container; prevent TOCTOU escapes when creating/opening/renaming. Do not follow symbolic links or import tar without validation. Text files UTF-8; preserve BOM and LF/CRLF; do not rewrite binaries or mixed EOL without confirmation. Binary assets via bounded upload/download endpoints, not base64 by default. Initial limits: source file 5 MiB, asset 50 MiB, project snapshot 250 MiB/10k entries; configurable by admin within reasonable limits.

`diskHash = SHA256(exact bytes)`; GET document returns ETag. PUT requires `If-Match` or `If-None-Match: *` for creation. Lock per project for app mutations; read current hash, check precondition, write temp in same directory, fsync + atomic rename and update metadata/event. Revalidate state before rename; an external writer that does not use locks can compete in the final window, do not promise absolute exclusion. Watcher `watchfiles` plus re-scan on reconnection; deduplicate events from our own save and handle rename, delete. If file is clean, reload; if dirty, compare/reload/save-as, never overwrite automatically. Hash per file in Git and patch operations; writes block if there is an editor lease with known dirty state or a pending draft. A disconnected tab may edit locally, so reconnection re-verifies hashes. Writer lease (UUID + heartbeat every 10 s, expiry 30 s) prevents two active tabs editing; take control only after a warning. Does not replace CAS.

Backend drafts associated with project/path/editor generation/version and base hash; persist debounce ~1 s and confirm version. IndexedDB (local origin) as immediate fallback on disconnection; do not send drafts to MCP by default. Recovery on restart: compare hash, restore to buffer if it matches or show diff; do not write to disk without explicit action. Remove draft only if save is confirmed for the same generation/version. A draft from another generation is never replaced implicitly: the new generation must name it explicitly (`supersede`) after Restore, or the user discards it first; until then new edits stay in IndexedDB. Browser file mutations (create, upload, rename, delete) carry the lease generation and are refused for non-holders. Draft quotas and cleanup UI; inform that they contain documents without their own encryption. Backup of SQLite volume and filesystem; do not assume distributed transaction. File revisions are authoritative, reconcile metadata after failure between rename and commit.

## 4. LaTeX language (FR-02–05,09,10)

TexLab supervised by API, one process per open project; idle TTL 5 min and initial maximum of 2 processes, restart with backoff. Run via fixed argv and allowlisted environment without credentials, root cwd, output and message size limits. Only trusted projects activate TexLab; prevent project-defined build/lint/forward-search executable configuration, disable build on save and external commands; validate behavior of the pinned version in M0. If it cannot be guaranteed, move TexLab to a restricted service or disable the affected functionality until resolved. Do not execute workspace commands sent by the client. API controls initialize/capabilities, workspace folders, `didOpen`/`didChange`/`didClose`/`didSave`, shutdown/exit. JSON-RPC LSP over stdio with Content-Length in bytes; read stdout separately from stderr, IDs, cancellations, limits and timeout; never shell. WebSocket `/api/v1/projects/{id}/lsp` carries bounded domain RPC, not an arbitrary tunnel to the server. Translate URI `file:///workspace/...` to project-relative paths, filter locations outside the project, filter capabilities and reject automatic `workspace/executeCommand` and `workspace/applyEdit`.

CodeMirror: LaTeX/BibTeX grammar evaluated in M0 (comments, escapes, math, verbatim, nested groups), completions contextualized by TexLab, sanitized hover with no active HTML, definitions/references with location. Negotiate UTF-16 and convert CodeMirror indices to 0-based line/character; end-exclusive ranges, astral Unicode and CRLF in tests. Version each document with `(generation, version)`; discard responses from old generations/revisions. Cancellations `$/cancelRequest`; coalesce didChange when applicable and prefer full sync if supported, incremental if required. Unversioned diagnostics only if they match the known state or are shown as unconfirmed. TexLab document symbols for outline; fallback parser limited to literal sections, no full macro expansion. Reconnect reinitializes LSP and resends open documents; does not replay stale changes.

## 5. Build (FR-06/07/09/19)

### Scheduler contract

API creates build UUID with `project_id`, engine enum, relative root_tex, trigger and `idempotency_key`. One active build globally initially and at most one coalescing pending per project. Manual from UI offers to save everything first; if dirty, CLI/MCP receives `DIRTY_DOCUMENT` (or explicit disk build and stale label). Auto after confirmed save and trust, debounce 800 ms; external ones coalesce when auto is active. Cancel modifies DB and publishes cancellation marker in spool. FIFO queue across projects and manual priority over auto for the same project; do not silently cancel manual.

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> preparing
  queued --> canceled
  preparing --> running
  preparing --> failed
  preparing --> canceled
  running --> canceling
  canceling --> canceled
  running --> validating
  running --> failed
  validating --> succeeded
  validating --> failed
  validating --> canceled
  preparing --> interrupted
  running --> interrupted
  canceling --> interrupted
  validating --> interrupted
```

Terminal: succeeded/failed/canceled/interrupted. API is authority for durable state. Worker state is reconciled via heartbeat and result; once terminal, do not promote late results. Startup marks orphaned active builds interrupted if there is no reconcilable result or active worker; avoid reusing UUIDs and clean up with safe retention. Keep queued durable, revalidate trust and hash before snapshot.

### Snapshot/spool

API copies saved source and regular assets to a new request directory (exclude `.git`, caches, `.latexmkrc`, symlinks, auxiliary files), generates manifest with SHA256, root, engine, policy version and timeout. Recheck hashes before and after copy, retry or mark `SNAPSHOT_CONFLICT` if they changed; do not promise atomic snapshot against external writers. Publish `ready.json` via rename; worker only reads complete requests and validates paths, limits, digest. Worker copies to private scratch `/jobs/<build_id>/src`, compiles in cwd, saves output to `/jobs/<id>/out`. `latexmk` with `-norc`, engine allowlist, `-synctex=1`, `-interaction=nonstopmode`, `-halt-on-error`, `-file-line-error`, `-outdir=...`, explicitly disable shell escape via flags/controlled config for each engine. Do not accept custom args or `.latexmkrc`; verify BibTeX/Biber, package hooks and flags in fixtures. `openin_any`/`openout_any` and controlled TeX configuration are additional defense, not a full sandbox. No network, no host mount, no secrets, no socket; see DOCKER_DEPLOYMENT.

Processes `asyncio.create_subprocess_exec`, start_new_session, read both streams without deadlock, limits: 120 s default/600 max, 2 vCPU/2 GiB RAM initially, pids 128, logs 4 MiB, PDF 100 MiB. SIGTERM signal to group and SIGKILL after 2 s; container init reaps children; check descendant processes and deadline. Worker heartbeat ~2 s, API detects 15 s without progress; if down, do not start new work until availability is confirmed. Incremental logs sequenced with offset and truncation; do not depend on a WS to rebuild them. Parse `file:line`/LaTeX warnings/multiline with snapshot paths mapped to sources; keep raw log, do not invent positions. LSP and build diagnostics separate, tagged revision/build_id, clean only the corresponding source.

Worker writes `result.json` + regular files to results directory and an atomic complete marker. API validates schema, paths/size/sha256, copies to API's immutable cache (does not serve bytes directly from spool), checks PDF with safe/bounded parser and existence of SyncTeX, records build and artifact in one transaction. A SyncTeX failure does not invalidate PDF; show sync unavailable. PDF.js loads candidate; if it fails, keep previous in UI and report invalid artifact; backend verifies before reverting reference (do not depend on browser ACK for CLI-only builds). Retention of last 3 terminals plus last valid, viewer pin and active builds; initial global quota 1 GiB; do not clean artifacts in use or active jobs. Export via HTTP download with safe filename.

## 6. PDF and SyncTeX (FR-07/08)

Local-only PDF endpoint (same access guard), `Range`/206 and immutable ETag, `Cache-Control: private, no-store` for sensitive documents, content type application/pdf and `nosniff`; PDF.js worker bundled, no embedded scripts/actions or external fetch. Virtualize visible pages, accessible text layer, render cancellation, zoom/rotation, fit, search, selection and preserve page/scroll if possible. New build updates preview only if validation is OK; stale indicator if manifest does not correspond to saved changes or dirty buffers.

SyncTeX requires exactly the `.pdf` + `.synctex.gz` pair and the manifest of the same build. Worker keeps scratch or a minimal package of paths/metadata for queries during retention; API uses a `sync` job spool with build_id, direction, page/position/path and request_id. Worker rehydrates original snapshot paths if scratch was cleaned; if it cannot, it returns `SYNC_UNAVAILABLE` and does not simulate a jump. `synctex view -i <line:column:path> -o <pdf>` and `synctex edit -o <page:x:y:pdf>` with validated arguments and fixed cwd, no shell. Backend receives and returns normalized points in unrotated PDF user space (1-based page, bottom-left origin, PDF points units, explicit cropbox). Adapter transforms SyncTeX top-left convention and page box per fixtures; do not assume inverting Y is enough for cropbox/rotation. Frontend uses the PDF.js viewport inverse transform `convertToPdfPoint` and `convertToViewportPoint`, coordinates relative to the CSS bounding rect, not DPR. Editor line 0-based→TeX 1-based; column semantics to be validated, line fallback if ambiguous. Filter external and included paths outside the manifest. Tests: zoom 50–200%, 0/90/180/270°, pages with crop offsets, Unicode and multi-file. If target hash does not match or source is dirty, mark stale and ask to save/recompile; never jump misleadingly. Initial tolerance ≤ 15 pt or same box/paragraph per fixture; do not promise per-character precision.

## 7. Bibliography, builders and Git

BibTeX: parser with input ranges or a dedicated validated parser; incremental index by saved bytes/active buffer; duplicate key checked across the project set. Add entry via localized insertion, preserve comments and unknown fields, escape per text/raw, do not reserialize everything. Inserted citation as a CodeMirror transaction. MathLive uses formula and inline/display/equation mode; warn about packages, selection frozen by version and range. Table builder model of rows/columns/alignment/style/caption/label, escape `& % $ # _ { } ~ ^ \\` in text mode; explicit raw, no multirow/longtable; emit deterministic code. Both actions keep undo and cancellation does not mutate. Validate output by compiling fixtures.

Git CLI argv allowlist: status porcelain v2 -z, diff, log, init, add, restore --staged (or equivalent), local commit. No shell, no remote, no reset/rebase/pull/push, nor host credentials. Relative paths after `--`, no pathspec magic, restricted configuration and hooks (`core.hooksPath` to a controlled empty directory, disable external diff/textconv/fsmonitor/submodules/executable filters; evaluate repo config/includes and trusted-only). If repo config cannot be neutralized, deny operations; do not run Git automatically in an untrusted project. Project lock and confirm changes; stage/commit does not apply browser dirty changes, review current stage, explicit local identity, no auto commit via MCP. Do not promise Git undo. CLI `git` and API share the same rules.

## 8. Security and access

No authentication: local-only, same-origin access model ([ADR-0006](adr/ADR-0006-local-no-auth.md), which supersedes the token/session/CSRF design of ADR-0001). Loopback only: the API binds `127.0.0.1` in dev; in Docker only the web proxy is published, on `127.0.0.1:${WEB_PORT}` (default 8080), the API is not exposed to the host and the worker has `network: none`. Never expose beyond loopback (no LAN, no reverse proxy or tunnel to the internet); that needs a new ADR with real authentication and TLS. One ASGI middleware, `AccessGuardMiddleware`, enforces: exact `Host` allowlist on every HTTP and WS request (DNS rebinding, 400 `HOST_NOT_ALLOWED`); `Origin`, when present, exactly equal to an allowed origin; `Sec-Fetch-Site`, when present, `same-origin` or `none` (`same-site` is rejected because another localhost port is same-site), else 403 `CROSS_ORIGIN_FORBIDDEN`; mutations must send `Content-Type: application/json` (415 `UNSUPPORTED_MEDIA_TYPE`), with `multipart/form-data` allowed only on the asset upload route and then only with an allowed Origin or with neither Origin nor Sec-Fetch-Site; WebSockets require an allowed `Origin` (rejected before accept). No CORS headers are ever sent. Requests with no Origin and no Sec-Fetch-Site (CLI, MCP adapter, `curl`) are allowed: any local process or user can use the API, which is equivalent to being able to read the workspace files; the model assumes a single-user machine. No cookies, tokens, CSRF or scopes exist. Client identity headers (`X-Latexws-Client`, `-Label`, `-Id`) are self-declared and serve audit and UX only. Best-effort guard rails stay in the API (`HUMAN_REQUIRED` for human operations declared as `mcp`, `BROWSER_REQUIRED` for lease/drafts/session, proposal client-key checks) and are not a security boundary. Unchanged layers: path safety, trusted-project gating of builds/TexLab/Git, worker isolation, TexLab with empty `PATH`, Git policy, proposals (digest/baseHash/TTL/CAS/dirty check), ETag/CAS, lease/drafts. No secrets in logs, OpenAPI, query URLs or repo files. Limit body size, rate and connections (global WebSocket caps: 32 event, 16 LSP, close 4429); sanitize hover/logs/error messages, CSP, text escaping, no untrusted active content. Remote/multi-user deployment excluded.

MCP `stdio` only; the agent client starts `latexws-mcp --project <id|name>` on the host. The adapter, not the API, narrows what an agent can do: the project is bound at launch, the default tool list is read-only, and `--allow-propose`, `--allow-apply` (requires `--allow-propose`), `--allow-build` and `--allow-git-read` add tools; disallowed tools are not listed. `propose_patch` creates a non-mutating proposal; `apply_patch` works only on a proposal a human approved in the web UI or with `latexws proposal approve`, with base hashes, expiry and digest, one file per proposal in MVP, only by the same client (client id) that proposed it. There is no approve, reject, trust, write or commit tool. Revalidate diff/dirty/hash/trust; audit metadata (client kind and label) without content. No arbitrary commands, no absolute paths, no package installs or network. Resources/documents/logs are untrusted data, not instructions for the agent. Honest limitation: an agent with shell access can call the HTTP API directly, exactly as it can edit files on disk; the MCP flags constrain the agent's tool surface, not the machine. See CLI_MCP.

## 9. REST, WS, observability and quality

OpenAPI Pydantic -> `openapi-typescript` and `openapi-fetch`; `GET /api/v1/health` minimal non-sensitive version; `GET /doctor` is public (no secrets). Export schema offline in CI and check diff, WS/spool discriminated unions and explicit JSON Schema, compatibility tests. RFC 9457-style problem details with code and request_id; no public stacktrace. WS events sequenced with bounded replay or refetch; single API and epoch per startup; client re-queries snapshot if there is a gap or epoch changes. HTTP mutation retries only idempotent or with key; POST build/proposals support key. Structured logging to stderr, request_id/build_id, redaction; local metrics for queue depth, build duration, LSP restart, draft failure and worker heartbeat; no external telemetry. Health checks separated into readiness/liveness. Unit tests, contracts, integration with real SQLite, worker test harness, Docker smoke, Playwright Chromium (target: Chrome on macOS only). PRD NFRs are targets, measure on hardware and recorded versions (Apple Silicon ARM64 and AMD64 initially). Do not declare features implemented before tests.

## 10. References

- [FastAPI WebSockets](https://fastapi.tiangolo.com/advanced/websockets/)
- [uv workspaces](https://docs.astral.sh/uv/concepts/projects/workspaces/), [pnpm workspace](https://pnpm.io/workspaces/)
- [OpenAPI TypeScript](https://openapi-ts.dev/), [TanStack Router](https://tanstack.com/router/latest/docs/overview)
- [TexLab](https://github.com/latex-lsp/texlab), [LSP](https://microsoft.github.io/language-server-protocol/)
- [latexmk CTAN](https://ctan.org/pkg/latexmk), [SyncTeX](https://ctan.org/pkg/synctex), [PDF.js](https://mozilla.github.io/pdf.js/examples/), [CodeMirror](https://codemirror.net/docs/), [MathLive](https://mathlive.io/)
- [MCP Python SDK](https://py.sdk.modelcontextprotocol.io/), [Docker security](https://docs.docker.com/engine/security/), [OWASP Docker](https://cheatsheetseries.owasp.org/cheatsheets/Docker_Security_Cheat_Sheet.html)

Details of TexLab, latexmk, SyncTeX, Git and the pinned SDK API are verified via M0 spikes; the toolchain has not been run in this deliverable.
