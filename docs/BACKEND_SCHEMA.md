# Backend Schema · v0.2.0

Versioned REST contract and WebSocket events, Pydantic models, reference DDL [schema.sql](schema.sql). Alembic migrations and SQLAlchemy 2 repositories to be implemented. Do not expose the DB to CLI/MCP/worker.

## 1. Data model

```mermaid
erDiagram
  PROJECT ||--o| PROJECT_SETTINGS : configures
  PROJECT ||--o| SESSION : remembers
  SESSION ||--o{ SESSION_TAB : contains
  PROJECT ||--o{ DRAFT : recovers
  PROJECT ||--o{ BUILD : produces
  BUILD ||--o| ARTIFACT : creates
  PROJECT ||--o| LAST_GOOD_ARTIFACT : points_to
  ARTIFACT ||--o| LAST_GOOD_ARTIFACT : selected
  PROJECT ||--o| EDITOR_LEASE : locks
  PROJECT ||--o{ PATCH_PROPOSAL : contains
  PRINCIPAL ||--o{ PATCH_PROPOSAL : proposes
  PRINCIPAL ||--o{ AUDIT_EVENT : invokes
```

| Entity | Responsibility / constraints |
|---|---|
| project | UUID, root_relative_path/root_key unique, name, trust, timestamps; canonical root within the mount |
| project_settings | TeX root, engine enum, auto build/save, debounce, timeout |
| app_setting | key and JSON validated with a schema per setting |
| session / session_tab | layout state, viewer, active file, position, order |
| draft | text, EOL/BOM, base_hash, generation, buffer_version; non-authoritative |
| build | UUID, project, root, trigger, durable state, idempotency, manifest/log, exit code |
| artifact | PDF/SyncTeX paths (opaque), digest, bytes, server validation; relation per build |
| last_good_artifact | pointer to the last valid artifact of the same project |
| principal | kind browser/cli/mcp, token hash, project scope, permissions, TTL/revoke |
| browser_login_code | one-use hashed code, expiration and transactional consumption |
| editor_lease | generation and expiration, known dirty paths, holder |
| patch_proposal | one file, hash, diff, digest, status, approval and expiry |
| audit_event | action, outcome, actor, project, request ID, metadata without secrets |

SQLite local volume, WAL, foreign_keys=ON per connection, busy_timeout=5000, single writer/short operations; timestamps UTC RFC3339, UUID text, SHA256 hex. SQLAlchemy session per use case, avoid external I/O inside a transaction; filesystem/DB state reconciled. Migrations and backup with SQLite backup API, do not copy the active DB without WAL. Do not store data in the container's ephemeral layer. The .tex/.bib/assets files and Git remain on the filesystem. Patch approval requires verifying `status=pending`, human principal, digest/hash, TTL; apply CAS transition to `applying`, persist the expected result hash before rename, reconcile on restart against disk hash, mark interrupted if ambiguous. Do not automatically re-run changes after a crash. Audit retention configurable at 30 days, do not delete referenced tokens (revoke), expired proposals purge patch content per policy. Quotas, cleanup and artifact pin in TRD.

## 2. API conventions

Prefix `/api/v1`, JSON camelCase; UUID strings; relative paths UTF-8 with `/` in body/query (do not interpolate arbitrary paths into URLs); errors `application/problem+json` with `type,title,status,detail,code,requestId,retryable`; no stack traces. Cursor-based lists with `limit` 1..200. Bearer for CLI/MCP, session cookie + CSRF for browser. Strong byte ETag (`"<sha256>"`); `If-Match` required for overwrite, `If-None-Match: *` for create, 428 if missing; 412 hash mismatch, 409 dirty/lease/snapshot conflict, 401/403 auth/scope, 422 input, 429 limit, 503 service offline. PATCH proposal `baseHash` in body. All project endpoints authorize project scope membership. `Idempotency-Key` for POST build/proposal; repeating the payload returns the same object, a different one returns 409. No shell/raw filesystem endpoints.

In tables, `P` = `/api/v1/projects/{projectId}`; `A` = `/api/v1`. `human` means browser session or human CLI (MCP forbidden even if it tries the endpoint directly). 200 response unless indicated.

| Method + route | Input / output | Permission |
|---|---|---|
| GET A/health | version and basic readiness | minimal public |
| GET A/doctor | services and versions (no secrets) | admin |
| POST A/auth/bootstrap | installation secret → CLI token | host bootstrap |
| POST A/auth/browser-codes | TTL → code | admin human |
| POST A/auth/session | code → cookie + CSRF | one use |
| DELETE A/auth/session | logout | human |
| POST/GET A/tokens | scopes/project/TTL → token once / metadata | admin human |
| DELETE A/tokens/{id} | revoke | admin human |
| GET A/workspace/directories | relative parent, cursor → folders | human |
| GET/POST A/projects | filters / register or create, template, rootRelativePath → project | list/read or human create |
| GET P | metadata, revision state | project:read |
| PATCH P/settings | root, engine, auto, timeout | human write |
| PUT P/trust | trusted boolean | admin human |
| DELETE P | unregister, do not delete source | human |
| GET P/files | parent, cursor → lazy tree | project:read |
| GET P/document | path → DocumentSnapshot + ETag | project:read |
| PUT P/document | path, text, eol, bom, optional generation/version + CAS → hash | files:write human |
| POST P/files | create dir/file/asset (multipart for asset) | human write |
| POST P/files/rename | from, to, baseHash for files (dirs: manifest hash) | human write |
| DELETE P/files | path, expected hash/manifest, confirm | human write |
| GET P/assets | path → safe type and bounded bytes | project:read |
| GET/PUT P/session | tabs, layout, viewer | browser human |
| GET/PUT/DELETE P/drafts | versioned draft, path and generation; PUT from another generation while a foreign draft exists → 409 `DRAFT_RECOVERY_PENDING` unless `supersede {generation, version}` names it exactly | browser human |
| POST/PUT/DELETE P/lease | acquire/renew/release + generation, dirtyPaths | browser human |
| GET/POST P/builds | list / trigger, root, engine, savedOnly → 202 Build | builds:read / builds:run + trust |
| GET P/builds/{id} | status, progress, artifact id | builds:read |
| POST P/builds/{id}/cancel | 202 status | builds:run |
| GET P/builds/{id}/logs | offset, limit → chunks/nextOffset | builds:read |
| GET P/diagnostics | source, buildId, path → locations/messages | project:read |
| GET P/artifacts/latest | latest good + stale | builds:read |
| GET P/artifacts/{id}/pdf | Range/206, ETag, optional download | builds:read |
| POST P/artifacts/{id}/sync | forward/inverse + hash → locations/boxes | builds:read |
| GET P/bibliography | entries and warnings | project:read |
| GET P/git/status, /git/diff, /git/log | path/staged filters | git:read + trust |
| POST P/git/init, /git/stage, /git/unstage, /git/commit | base state and typed args | git:write human + trust |
| GET/POST P/proposals | list / path, baseHash, unified diff → proposal | patches:propose or human review |
| GET P/proposals/{id} | diff, digest and status | proposer or human |
| POST P/proposals/{id}/approve | digest/baseHash → approved, TTL | human approve |
| POST P/proposals/{id}/reject | rejection | human approve |
| POST P/proposals/{id}/apply | digest → resultHash | patches:apply + approved |
| GET P/activity | audit metadata | human read |
| WS P/events | events, reconnect | project:read (filter scopes) |
| WS P/lsp | allowlisted methods and versions | browser human + trust |

Text file create uses PUT with `If-None-Match`; POST files restricted to new directories/assets, no overwrite. `GET /projects` with MCP token returns exclusively the authorized project. `build` validates configured root and engine, not free paths or shell arguments. The bibliography parser for the active buffer may run in the frontend; the API indexes saved disk content.

## 3. Reference DTO

```ts
type Hash = string;
type Position = {line: number; character: number}; // UTF-16, zero-based
type Range = {start: Position; end: Position};
type Version = {generation: string; version: number};
type Engine = 'pdflatex'|'xelatex'|'lualatex';
type DocumentSnapshot = {path: string; text: string; diskHash: Hash; eol: 'LF'|'CRLF'|'MIXED'; bom: boolean};
type BuildStatus = 'queued'|'preparing'|'running'|'canceling'|'validating'|'succeeded'|'failed'|'canceled'|'interrupted';
type Build = {id: string; projectId: string; rootTex: string; engine: Engine; status: BuildStatus; trigger: 'manual'|'auto'|'cli'|'mcp'; artifactId?: string; errorCode?: string};
type Diagnostic = {source: 'lsp'|'build'; message: string; severity: 'error'|'warning'|'info'|'hint'; path?: string; range?: Range; version?: Version; buildId?: string; stale: boolean};
type SyncRequest = {direction:'forward'; path:string; position:Position; diskHash:Hash} | {direction:'inverse'; page:number; x:number; y:number};
type SyncResult = {kind:'boxes'; boxes:{page:number;x:number;y:number;width:number;height:number}[]} | {kind:'locations'; locations:{path:string;position:Position;diskHash:Hash}[]};
```

Inverse requires validating current hash and dirty state of the target before jumping; PDF coordinates without rotation and page 1-based. Do not mix CSS/canvas transforms with PDF units. Build logs offset by byte and truncation marker; decode UTF-8 safely. Patch diffs only one existing text file, limits 64 KiB/2000 lines, no rename/binary/symlink, apply hunks exactly without fuzz, preserve EOL/BOM; the digest covers canonical bytes, path, project and baseHash.

## 4. Events and LSP

```json
{"schemaVersion":1,"epoch":"boot-uuid","seq":42,"projectId":"project-uuid","type":"document.changed","data":{"path":"main.tex","diskHash":"sha256","origin":"mcp"}}
```

Types: `document.changed`, `file.created`, `file.deleted`, `file.renamed`, `build.status`, `build.log_available`, `artifact.ready`, `diagnostics.updated`, `lsp.status`, `proposal.changed`, `lease.changed`, `git.changed`, `project.changed`. Stream sequence per project and read scope (private events do not generate artificial gaps, or an explicit redaction signal). Ring replay max 1000 per project; `resume` epoch/lastSeq → replay or `resync_required`; GET state to recover. Browser Origin and cookie, token not in query string. Messages limited and heartbeat. Events are not authority for metadata; refetch/invalidate.

LSP WS envelope `requestId`, `method`, `path`, `version`, `params`; server `requestId`, `result/error`, `version`. Allowlist `open`, `change`, `close`, `save`, `complete`, `hover`, `definition`, `references`, `symbols`, `cancel`; map to LSP internally. Do not send arbitrary JSON-RPC or execution. JSON Schema tests, TS codegen and OpenAPI review in CI.

## 5. Worker spool (independent schema v1)

Request `/requests/{jobId}/ready.json`: schemaVersion, jobId, kind `build|sync`, opaque projectId, timeout, rootTex, engine, policyVersion, file manifest (path/hash/size), sync input if applicable; a sync request may also carry `rehydrate` (build manifest + `rehydrate/<stem>.pdf` and `.synctex.gz`, see ADR-0004) for builds whose worker scratch is gone. Requests are RO for the worker, `cancel.json` written by API. Result `/results/{jobId}/result.json`: schemaVersion, jobId, terminalStatus, exitCode, errorCode, logBytes, artifact manifest, sync result; heartbeat/status and log stream separate. Worker writes result marker last; API validates no symlinks and hashes before copying; result paths are not URLs. Do not trust worker messages as commands. Tests for malformed, traversal, late result, double read and restart. Worker does not write DB state; API reconciles. DDL executed on a test SQLite, not a migration implementation.
