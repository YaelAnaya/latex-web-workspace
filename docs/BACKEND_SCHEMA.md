# Backend Schema · v0.2.0

Versioned REST contract and WebSocket events, Pydantic models, reference DDL [schema.sql](schema.sql) (head, after migration `0009_reference_files`; `0002_local_access` is described in [ADR-0006](adr/ADR-0006-local-no-auth.md), spaces in [ADR-0007](adr/ADR-0007-projects-workspaces-library.md)). Alembic migrations and SQLAlchemy 2 repositories to be implemented. Do not expose the DB to CLI/MCP/worker.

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
  SPACE ||--o{ SPACE_PROJECT : groups
  PROJECT ||--o| SPACE_PROJECT : "belongs to at most one"
  PROJECT ||--o| PROJECT_LIFECYCLE : "archived / trashed"
  REFERENCE ||--o{ PROJECT_REFERENCE : "used by"
  PROJECT ||--o{ PROJECT_REFERENCE : uses
  PROJECT ||--o| PROJECT_LIBRARY_FILE : "owns pliego.bib"
```

| Entity | Responsibility / constraints |
|---|---|
| project | UUID, root_relative_path/root_key unique, name, trust, timestamps; canonical root within the mount |
| project_settings | TeX root, engine enum, auto build/save, debounce, timeout |
| app_setting | key and JSON validated with a schema per setting |
| session / session_tab | layout state, viewer, active file, position, order |
| draft | text, EOL/BOM, base_hash, generation, buffer_version; non-authoritative |
| build | UUID, project, root, trigger, durable state, `client_id` (client key, nullable) with idempotency `UNIQUE(project_id, client_id, idempotency_key)`, manifest/log, exit code |
| artifact | PDF/SyncTeX paths (opaque), digest, bytes, server validation; relation per build |
| last_good_artifact | pointer to the last valid artifact of the same project |
| editor_lease | generation and expiration, known dirty paths; keyed by generation, no principal |
| patch_proposal | one file, hash, diff, digest, status, approval and expiry; proposer: `client_id TEXT NOT NULL` (client key), `client_kind` (web/cli/mcp), `client_label`; approver: `approved_by_kind`, `approved_by_label`; `UNIQUE(project_id, client_id, idempotency_key)` |
| space | UUID, name (1..80 characters after trimming, unique ignoring case), timestamps. A named group of projects; deleting it leaves its projects registered with no space |
| space_project | `(space_id, project_id)` link with `added_at`; `UNIQUE(project_id)` (a project is in at most one space); both foreign keys cascade |
| project_lifecycle | optional `archived_at` / `trashed_at` per project; no row means active. Archive and trash keep the space membership |
| reference | One entry of the global reference library: UUID, `citekey` (1..200 chars), `citekey_folded` (NFC + casefold, UNIQUE: keys are unique ignoring case), `entry_type` (lowercase), `fields` (JSON `[[name, rawValue], …]` in source order, raw values with delimiters, `#` and macros kept; ≤ 100 fields, each ≤ 20 000 chars), `doi` (normalised: lowercase, no `https://(dx.)doi.org/` or `doi:` prefix; indexed), derived plain `author`/`title`/`year` for search, timestamps |
| project_reference | `(project_id, reference_id)` explicit usage with `added_at`; both foreign keys cascade |
| project_library_file | ownership record of the generated `pliego.bib`: `path` (default `pliego.bib`), `generated_hash` (SHA-256 of Pliego's last successful write), `generated_at`; cascades with the project |
| audit_event | action, outcome, `client_kind`, `client_label` (self-declared, not an identity), project, request ID, metadata without secrets |

SQLite local volume, WAL, foreign_keys=ON per connection, busy_timeout=5000, single writer/short operations; timestamps UTC RFC3339, UUID text, SHA256 hex. SQLAlchemy session per use case, avoid external I/O inside a transaction; filesystem/DB state reconciled. Migrations and backup with SQLite backup API, do not copy the active DB without WAL. Do not store data in the container's ephemeral layer. The .tex/.bib/assets files and Git remain on the filesystem. Patch approval requires verifying `status=pending`, an approver client key different from the proposer's and not declared `mcp`, digest/hash, TTL; apply CAS transition to `applying`, persist the expected result hash before rename, reconcile on restart against disk hash, mark interrupted if ambiguous. Do not automatically re-run changes after a crash. Audit retention configurable at 30 days, expired proposals purge patch content per policy. Quotas, cleanup and artifact pin in TRD.

Migration `0002_local_access` (down revision `0001_initial`): drops `browser_login_code` and `principal`; renames `build.principal_id` to `client_id`; drops `editor_lease.principal_id`; `patch_proposal.proposer_id` becomes `client_id` plus `client_kind` and `client_label`, and `approved_by` becomes `approved_by_kind` and `approved_by_label`; `audit_event.principal_id` becomes `client_kind` and `client_label`. Data is preserved: kind and label are copied from the old principal and kind `browser` maps to `web`.

Migration `0004_single_workspace` (down revision `0003_workspaces`): collapses multi-memberships keeping, per project, the membership with the earliest `added_at` (ties: lowest `workspace_id`) and makes `idx_workspace_project_project` UNIQUE. Downgrade only relaxes the index (collapsed rows are not restored).

Migration `0005_library` (down revision `0004_single_workspace`): creates `reference` (+ `idx_reference_doi`), `project_reference` (+ `idx_project_reference_reference`) and `project_library_file` ([ADR-0007](adr/ADR-0007-projects-workspaces-library.md) §3). Downgrade drops them (the library is lost). Connections register the deterministic SQL function `lws_fold(text)` (NFC + casefold) used by library search.

Migration `0006_spaces` (down revision `0005_library`): the group of projects is a **space** ([ADR-0008](adr/ADR-0008-vocabulary.md)). Re-creates `workspace` → `space` and `workspace_project` → `space_project` (`workspace_id` → `space_id`) with their indexes, copies every row and rewrites `audit_event.action` `workspace.*` → `space.*`. Lossless both ways.

Migration `0007_reference_proposals` (down revision `0006_spaces`): creates `reference_proposal` with a partial unique index on `identity` (normalised DOI, else folded title) while pending, and an index on status ([ADR-0011](adr/ADR-0011-academic-research-mcp.md)). Downgrade drops it. Routes: `GET|POST /library/proposals` (open to agents, which list only their own) and `POST /library/proposals/{proposalId}/accept|reject` (human only).

Migration `0008_research_sessions` (down revision `0007_reference_proposals`): creates `research_session`, `research_query` and `reference_import`, and adds the origin and decision columns of `reference_proposal` ([ADR-0013](adr/ADR-0013-research-inbox.md), [RESEARCH.md](RESEARCH.md) §3–4). Downgrade loses the sessions, the queries and those columns; the proposals stay.

Migration `0009_reference_files` (down revision `0008_research_sessions`): creates `reference_file`, one row per reference with a temporary PDF ([ADR-0014](adr/ADR-0014-temporary-reference-pdfs.md)). The bytes are in `reference_files_dir`, outside the state directory. Downgrade drops the table.

Migration `0010_library_organisation` (down revision `0009_reference_files`): collections, tags, favourites and reading state of the references ([ADR-0016](adr/ADR-0016-library-organisation.md)). No existing row changes. Downgrade loses the organisation; the references stay.

Migration `0011_research_reading` (down revision `0010_library_organisation`): creates `reference_annotation` ([ADR-0017](adr/ADR-0017-reader-annotations.md)), `research_finding` and `gap_evidence` ([ADR-0018](adr/ADR-0018-research-findings.md)). Downgrade drops them with their notes and decisions.

Provider keys are not in the database: `state_dir/research.json` (0600). Routes: `GET /research/providers` (no keys), `PUT /research/providers/{provider}` (human only), `GET /research/credentials` (keys of enabled providers; 403 `LOCAL_CLIENT_REQUIRED` for the web UI).

## 2. API conventions

Prefix `/api/v1`, JSON camelCase; UUID strings; relative paths UTF-8 with `/` in body/query (do not interpolate arbitrary paths into URLs); errors `application/problem+json` with `type,title,status,detail,code,requestId,retryable`; no stack traces. Cursor-based lists with `limit` 1..200. No authentication; access is limited by the local access guard ([ADR-0006](adr/ADR-0006-local-no-auth.md)): exact `Host` allowlist (400 `HOST_NOT_ALLOWED`), `Origin` and `Sec-Fetch-Site` checks (403 `CROSS_ORIGIN_FORBIDDEN`), no CORS. Mutations (POST/PUT/PATCH/DELETE) must send `Content-Type: application/json`, even without a body, else 415 `UNSUPPORTED_MEDIA_TYPE`; only `POST P/files` for assets may use `multipart/form-data`, and then requires an allowed Origin or neither Origin nor Sec-Fetch-Site. Clients declare themselves with `X-Latexws-Client: web|cli|mcp` (default `web` with an allowed Origin, else `cli`; invalid gives 422 `CLIENT_INVALID`), optional `X-Latexws-Client-Label` (1..100 printable chars) and `X-Latexws-Client-Id` (UUID, one per process; MCP generates it); these are self-declared, for audit/events/UX, not a security control. Strong byte ETag (`"<sha256>"`); `If-Match` required for overwrite, `If-None-Match: *` for create, 428 if missing; 412 hash mismatch, 409 dirty/lease/snapshot conflict, 403 forbidden (`CROSS_ORIGIN_FORBIDDEN`, `HUMAN_REQUIRED`, `BROWSER_REQUIRED`, `SELF_APPROVAL_FORBIDDEN`, `PROPOSAL_CLIENT_MISMATCH`), 415 media type, 422 input (including `CLIENT_INVALID`), 429 limit, 503 service offline. PATCH proposal `baseHash` in body. There is no 401 anywhere. `Idempotency-Key` for POST build/proposal; repeating the payload returns the same object, a different one returns 409. No shell/raw filesystem endpoints.

In tables, `P` = `/api/v1/projects/{projectId}`; `A` = `/api/v1`. Permission vocabulary: `local` = any client passing the access guard; `human (not mcp)` = refused with 403 `HUMAN_REQUIRED` when the request declares `X-Latexws-Client: mcp`; `web` = requires client kind `web`, else 403 `BROWSER_REQUIRED`; `proposer client` = same client key as the proposer. These are best-effort guard rails on self-declared identity, not a security boundary. 200 response unless indicated.

| Method + route | Input / output | Permission |
|---|---|---|
| GET A/health | version and basic readiness | local |
| GET A/doctor | services and versions (no secrets) | local (public) |
| GET A/projects-root/directories | relative parent, cursor → folders of the projects root | human (not mcp) |
| GET/POST A/projects | list: `status` (all\|active\|archived\|trashed), `space` (space id, or `none` for projects in no space; unknown id → 404 `SPACE_NOT_FOUND`), cursor, limit. Create: `rootRelativePath`, optional `displayName`, `template`, `spaceId` (joins that space in the same unit of work; unknown → 404 `SPACE_NOT_FOUND`, nothing created) → project | list: local; create: human (not mcp) |
| POST A/projects/batch/space | `{projectIds: string[1..500 unique], spaceId: string\|null}` → `{items: Project[]}` in request order; moves every project into the space (replacing its current one) or clears it with `null`; all or nothing (404 `PROJECT_NOT_FOUND` / `SPACE_NOT_FOUND`, 422 on bad size, duplicates or missing `spaceId`) | human (not mcp) |
| POST A/projects/batch/lifecycle | `{projectIds: string[1..500 unique], change: "archive"\|"trash", value: boolean}` → `{items: Project[]}`; same semantics as `PUT P/archive` / `PUT P/trash`, all or nothing (404 `PROJECT_NOT_FOUND`) | human (not mcp) |
| PUT P/archive, PUT P/trash | `{archived}` / `{trashed}` → project | human (not mcp) |
| GET/POST A/spaces | list (sorted by name, `projectCount` = active members) / `{name}` (1..80; 409 `SPACE_EXISTS`, 422 `SPACE_NAME_INVALID`) | list: local; create: human (not mcp) |
| GET/PATCH/DELETE A/spaces/{spaceId} | space / rename / delete the group only (projects stay, with no space) | read: local; write: human (not mcp) |
| PUT A/spaces/{spaceId}/projects/{projectId} | moves the project into the space, replacing any previous one; idempotent → space | human (not mcp) |
| DELETE A/spaces/{spaceId}/projects/{projectId} | clears the project's space only if it is this one; idempotent → space | human (not mcp) |
| GET P | metadata, revision state | local |
| PATCH P/settings | root, engine, auto, timeout | human (not mcp) |
| PUT P/trust | trusted boolean | human (not mcp) |
| DELETE P | unregister, do not delete source | human (not mcp) |
| GET P/files | parent, cursor → lazy tree | local |
| GET P/document | path → DocumentSnapshot + ETag | local |
| PUT P/document | path, text, eol, bom, optional generation/version + CAS → hash | human (not mcp) |
| POST P/files | create dir/file/asset (multipart for asset) | human (not mcp) |
| POST P/files/rename | from, to, baseHash for files (dirs: manifest hash) | human (not mcp) |
| DELETE P/files | path, expected hash/manifest, confirm | human (not mcp) |
| GET P/assets | path → safe type and bounded bytes | local |
| GET/PUT P/session | tabs, layout, viewer | web |
| GET/PUT/DELETE P/drafts | versioned draft, path and generation; PUT from another generation while a foreign draft exists → 409 `DRAFT_RECOVERY_PENDING` unless `supersede {generation, version}` names it exactly | web |
| POST/PUT/DELETE P/lease | acquire/renew/release + generation, dirtyPaths | web |
| GET/POST P/builds | list / trigger, root, engine, savedOnly → 202 Build | list: local; trigger: local + trust |
| GET P/builds/{id} | status, progress, artifact id | local |
| POST P/builds/{id}/cancel | 202 status | local |
| GET P/builds/{id}/logs | offset, limit → chunks/nextOffset | local |
| GET P/diagnostics | source, buildId, path → locations/messages | local |
| GET P/artifacts/latest | latest good + stale | local |
| GET P/artifacts/{id}/pdf | Range/206, ETag, optional download | local |
| POST P/artifacts/{id}/sync | forward/inverse + hash → locations/boxes | local |
| GET P/bibliography | entries and warnings; entries/files of the generated `pliego.bib` carry `source: "library"` (others `"project"`), and a key defined both there and in a project `.bib` gives one `library-conflict` warning on the project file's entry (instead of `duplicate-key`) | local |
| GET A/library/references | `query` (case-insensitive AND of terms over citekey/author/title/year/type/doi), `projectId` (only references that project uses; unknown → 404 `PROJECT_NOT_FOUND`), cursor, limit 1..200 → `{items: Reference[], total, nextCursor}` sorted by citekey; `Reference` = id, citekey, entryType, fields `[{name, value}]` (raw values), doi, author, title, year, projectCount, projects `[{id, displayName}]` (those that use it, by name), createdAt, updatedAt | local |
| POST A/library/references | `{bibtex}` with exactly one entry → 201 Reference; 422 `REFERENCE_BIBTEX_INVALID` (malformed, zero or several entries), 422 `REFERENCE_INVALID` (limits), 409 `REFERENCE_CITEKEY_TAKEN` (key exists ignoring case; `existingId` in the problem), 413 `LIBRARY_IMPORT_TOO_LARGE` (> 5 MiB) | human (not mcp) |
| GET A/library/references/{referenceId} | Reference; 404 `REFERENCE_NOT_FOUND` | local |
| PUT A/library/references/{referenceId} | `{bibtex}` (one entry) replaces type, key and fields; the citekey may change when free (409 `REFERENCE_CITEKEY_TAKEN`); regenerates `pliego.bib` of every project using it | human (not mcp) |
| DELETE A/library/references/{referenceId} | 204; removes its usages and its PDF and regenerates the affected projects | human (not mcp) |
| PUT A/library/references/{referenceId}/file | multipart `file` (PDF, up to `max_asset_bytes`) → Reference with `file: {originalName, sizeBytes, addedAt, expiresAt}`; replaces the previous one; 422 `REFERENCE_FILE_NOT_PDF`, 413 `REFERENCE_FILE_TOO_LARGE` | human (not mcp) |
| GET A/library/references/{referenceId}/file | the PDF inline, with byte ranges; postpones its expiry; 404 `REFERENCE_FILE_NOT_FOUND` | local |
| DELETE A/library/references/{referenceId}/file | 204, idempotent; keeps the reference | human (not mcp) |
| DELETE A/library/files | 204; deletes every temporary PDF | human (not mcp) |
| POST A/library/references/batch/usage | `{referenceIds: string[1..500 unique], projectId, used}` → `{items: Reference[]}` in request order; all or nothing (404 `PROJECT_NOT_FOUND` / `REFERENCE_NOT_FOUND`, 422 `BATCH_SIZE_INVALID` / `BATCH_DUPLICATE_IDS` / `ID_INVALID`); regenerates the project | human (not mcp) |
| POST A/library/import/preview | `{bibtex}` (≤ 5 MiB UTF-8, ≤ 5000 entries, else 413 `LIBRARY_IMPORT_TOO_LARGE`) → `{items: [{citekey, entryType, title, status: new\|identical\|conflict, existingId?, reason?: citekey\|doi}], warnings: [{kind: malformed\|invalid\|duplicate-key, message, line?, key?, reason?}]}`; writes nothing | local |
| POST A/library/import | `{bibtex, resolutions: {[citekey]: "skip"\|"replace"}}` → `{created, replaced, skipped}`; one transaction; identical entries, duplicates inside the payload and entries over the limits are skipped; conflicts are skipped unless resolved with `replace` (overwrites `existingId`); affected projects regenerated after commit | human (not mcp) |
| GET A/library/export | `projectId?`, `ids?` (comma-separated, unknown ignored; 422 `ID_INVALID`) → `text/x-bibtex` sorted by citekey (whole library without filters) | local |
| GET P/references | same query and shape as `GET A/library/references` filtered to the project | local |
| PUT/DELETE P/references/{referenceId} | use / stop using (idempotent) → Reference; regenerates `pliego.bib` | human (not mcp) |
| GET P/library-file | `{path, state: absent\|synced\|modified\|missing\|unavailable, stale, referenceCount, loaded, rootTex}`; `loaded` = the root `.tex` has `\addbibresource{pliego.bib}` or a `\bibliography{…}` listing `pliego` (commented lines ignored); `stale` = Pliego's file but older than the library | local |
| POST P/library-file/restore | overwrite with the generated version → library-file status; 409 `PROJECT_TRASHED`, 503 `PROJECT_FOLDER_UNAVAILABLE` | human (not mcp) |
| POST P/library-file/adopt-edits | parse the on-disk file: each entry updates the library reference with its citekey (or creates it) and is used by the project; used references missing from the file stop being used; then regenerate → `{created[], updated[], unchanged, removed[], file}`; 404 `LIBRARY_FILE_NOT_FOUND`, 422 `LIBRARY_FILE_UNREADABLE` / `REFERENCE_INVALID`, 409 `PROJECT_TRASHED` | human (not mcp) |
| GET P/git/status, /git/diff, /git/log | path/staged filters | local + trust |
| POST P/git/init, /git/stage, /git/unstage, /git/commit | base state and typed args | human (not mcp) + trust |
| GET/POST P/proposals | list / path, baseHash, unified diff → proposal; clients declaring `mcp` see only their own | local |
| GET P/proposals/{id} | diff, digest and status | local (`mcp`: own only) |
| POST P/proposals/{id}/approve | digest/baseHash → approved, TTL; approver client key must differ from the proposer's (`SELF_APPROVAL_FORBIDDEN`) | human (not mcp) |
| POST P/proposals/{id}/reject | rejection | human (not mcp) |
| POST P/proposals/{id}/apply | digest → resultHash; requires status approved, matching digest, same client key as proposer (`PROPOSAL_CLIENT_MISMATCH`) | proposer client |
| GET P/activity | audit metadata (clientKind, clientLabel) | local |
| WS P/events | events, reconnect; allowed `Origin` required, global cap 32 (close 4429) | local (Origin required) |
| WS P/lsp | allowlisted methods and versions; allowed `Origin` required, global cap 16 (close 4429), trust | web (Origin required) + trust |

Removed with ADR-0006: `/auth/*` (bootstrap, browser codes, session) and `/tokens*`.

**Generated `pliego.bib`.** Written at the project root after every change of the project's usage or of a reference it uses: a two-line `%` header ("Generated by Pliego … Do not edit") then the used references sorted by citekey (`@type{key,\n  name = value,\n}`, raw values verbatim). Created on first usage; when usage drops to zero a file Pliego owns becomes header-only (never deleted). Before writing, the on-disk SHA-256 must equal `generated_hash` (or the file be absent, or already equal the new content); otherwise it is left alone (`modified`) until restore/adopt-edits. Writes hold the project lock, use the atomic symlink-safe write and publish `file.created`/`document.changed` (origin of the caller) like any other write; trashed projects and unavailable roots are skipped (`unavailable`). Untrusted projects are written like document saves (trust gates TeX, LSP and Git only). Library writes are audited as `library.reference.create|update|delete`, `library.import`, `library.usage.add|remove` (with the project), `library.file.restore` and `library.file.adopt_edits`; usage changes also publish `project.changed` with `change: "library"`.

Text file create uses PUT with `If-None-Match`; POST files restricted to new directories/assets, no overwrite. `GET /projects` returns all registered projects to any client (each carries `spaceId`, nullable: the one space it belongs to); the MCP adapter itself is bound to one project with `--project`. `build` validates configured root and engine, not free paths or shell arguments. The bibliography parser for the active buffer may run in the frontend; the API indexes saved disk content.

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

Client identity DTOs (ADR-0006): `type ClientKind = 'web'|'cli'|'mcp'`; `ProposalSummary` carries `proposerKind`, `proposerLabel`, `approvedByKind`, `approvedByLabel` (all nullable, no proposer id); `ActivityEvent` carries `clientKind` and `clientLabel` (nullable). All are self-declared values, not verified identities.

Inverse requires validating current hash and dirty state of the target before jumping; PDF coordinates without rotation and page 1-based. Do not mix CSS/canvas transforms with PDF units. Build logs offset by byte and truncation marker; decode UTF-8 safely. Patch diffs only one existing text file, limits 64 KiB/2000 lines, no rename/binary/symlink, apply hunks exactly without fuzz, preserve EOL/BOM; the digest covers canonical bytes, path, project and baseHash.

## 4. Events and LSP

```json
{"schemaVersion":1,"epoch":"boot-uuid","seq":42,"projectId":"project-uuid","type":"document.changed","data":{"path":"main.tex","diskHash":"sha256","origin":"mcp"}}
```

Types: `document.changed`, `file.created`, `file.deleted`, `file.renamed`, `build.status`, `build.log_available`, `artifact.ready`, `diagnostics.updated`, `lsp.status`, `proposal.changed`, `lease.changed`, `git.changed`, `project.changed` (`change`: created, registered, settings, trust, unregistered, lifecycle, spaces, library). Stream sequence per project. Ring replay max 1000 per project; `resume` epoch/lastSeq → replay or `resync_required`; GET state to recover. Allowed `Origin` required on the WebSocket handshake (no cookies, no tokens); the event stream is not available to clients without an Origin (CLI/MCP poll REST). Event `origin`: `ui` for web, `cli`, `mcp` by declared client kind. Messages limited and heartbeat. Events are not authority for metadata; refetch/invalidate.

LSP WS envelope `requestId`, `method`, `path`, `version`, `params`; server `requestId`, `result/error`, `version`. Allowlist `open`, `change`, `close`, `save`, `complete`, `resolve`, `hover`, `definition`, `references`, `symbols`, `cancel`; map to LSP internally. `resolve` (`completionItem/resolve`) fills `documentation`/`detail` of one completion item, for example citation details: request `{requestId, method:"resolve", path, version, params:{item:{label, data}}}`, where `data` is the opaque string the server put on an item of an earlier `complete` result. The result is one completion item (same DTO as `complete` items, `data` echoed), sanitized like hover (HTML stripped, links and images flattened, size capped). `complete` items carry `data` (`"<requestId>:<n>"`, an index into a bounded per-session LRU cache of the raw TexLab items, 2048 entries; TexLab's own `data` is never sent to the client). Unknown, expired or other-document `data` gives `error.code = "RESOLVE_UNAVAILABLE"`; an older document `version` gives `stale: true`. The status message lists `resolve` in `methods` only when TexLab advertises `completionProvider.resolveProvider`. Do not send arbitrary JSON-RPC or execution. JSON Schema tests, TS codegen and OpenAPI review in CI.

## 5. Worker spool (independent schema v1)

Request `/requests/{jobId}/ready.json`: schemaVersion, jobId, kind `build|sync`, opaque projectId, timeout, rootTex, engine, policyVersion, file manifest (path/hash/size), sync input if applicable; a sync request may also carry `rehydrate` (build manifest + `rehydrate/<stem>.pdf` and `.synctex.gz`, see ADR-0004) for builds whose worker scratch is gone. Requests are RO for the worker, `cancel.json` written by API. Result `/results/{jobId}/result.json`: schemaVersion, jobId, terminalStatus, exitCode, errorCode, logBytes, artifact manifest, sync result; heartbeat/status and log stream separate. Worker writes result marker last; API validates no symlinks and hashes before copying; result paths are not URLs. Do not trust worker messages as commands. Tests for malformed, traversal, late result, double read and restart. Worker does not write DB state; API reconciles. DDL executed on a test SQLite, not a migration implementation.
