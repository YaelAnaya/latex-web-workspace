# ADR-0001 · API foundation (M1-02/03/04, M2-01)

**Status:** accepted · **Date:** 2026-12-10 · **Scope:** `apps/api`, `packages/contracts` (`api.py`, `events.py`, `errors.py`)

> **Superseded in part by [ADR-0006](ADR-0006-local-no-auth.md) (2026-12-11).** Authentication and
> authorization were removed in favour of a local-only, same-origin access model. Section 3
> (authentication, tokens, bootstrap, browser login, sessions, CSRF, scopes, audit of auth failures),
> the credential parts of sections 1, 4, 6 and 7, and the per-principal WebSocket cap under
> "Consequences" no longer apply. The text below is kept as the historical record; superseded
> items are marked inline. Everything else (layering, persistence, paths, events, errors, OpenAPI)
> still holds.

The spec (TRD, BACKEND_SCHEMA, schema.sql, PRD FR-16, DOCKER_DEPLOYMENT) fixes most of the
foundation. This ADR records the choices made where it is silent. In each case we picked the
simplest secure option. Anything here can be revisited by a later ADR.

## 1. Layout and layering

- Package `latexws-api`, module `latex_api` with `domain/ application/ infrastructure/ transport/`.
  `domain` and `application` import no FastAPI, Starlette, SQLAlchemy, Alembic, HTTPX or
  subprocess (checked with grep during review). Composition root: `latex_api/container.py`. App
  factory: `latex_api.main:create_app`. CLI: `latexws-api [serve|migrate|backup]`.
- **Migrations live inside the package** (`latex_api/infrastructure/db/migrations/`), not at
  `apps/api/migrations/` as the README tree shows. That way they ship in the wheel and the
  Docker image, and `prepare_runtime` can find them without relying on the source checkout.
- Repositories use **SQLAlchemy Core** and map rows to frozen domain dataclasses. The DDL is owned
  by Alembic, and `tables.py` only describes columns for queries. A test checks that both agree.
- Authorization runs in application use cases through `Guard.require(ctx, Requirement(...))`.
  Transport only authenticates (extracts the principal) and enforces CSRF/Origin for cookies.
  *(Superseded by ADR-0006: no principal, no `Guard` scopes; `AccessGuardMiddleware` checks Host,
  Origin and Sec-Fetch-Site, and use cases keep only the best-effort human-operation checks.)*

## 2. Persistence

- The initial migration `0001_initial` runs the `CREATE` statements of `docs/schema.sql`
  **verbatim**. A test compares the normalized `sqlite_master` of a migrated database with one
  built from `schema.sql`. `PRAGMA foreign_keys` is applied per connection rather than in the
  migration. (Since ADR-0006, `docs/schema.sql` describes the head revision `0002_local_access`,
  which drops the principal/login-code tables; the same test now compares head with it.)
- Every connection sets `foreign_keys=ON`, `busy_timeout=5000` and `journal_mode=WAL`. The
  sqlite3 driver's legacy implicit transactions are disabled (`isolation_level=None`) and
  SQLAlchemy emits `BEGIN` itself. As a result DDL is transactional and write use cases use
  `BEGIN IMMEDIATE`, which avoids lock upgrade failures (`SQLITE_BUSY_SNAPSHOT`). Read use cases
  use a deferred `BEGIN`.
- Timestamps are stored as fixed-width UTC `YYYY-MM-DDTHH:MM:SS.ffffffZ`, so a `TEXT` comparison in
  SQL (for expiry checks) is chronological.
- Migrations run at startup (single process) and through `latexws-api migrate`. Backups use the
  sqlite3 backup API (`latexws-api backup --output PATH`). The backup writes a temp file, renames
  it, sets mode 0600 and never overwrites an existing file.

## 3. Authentication and authorization (superseded by ADR-0006)

Everything in this section was removed by ADR-0006, including the `principal` and `browser_login_code` tables (migration `0002_local_access`). The Host and Origin allowlists survive in a stricter form (exact `Host`, `Origin`, `Sec-Fetch-Site`, JSON content type, no CORS).

| Topic | Decision |
|---|---|
| Token format (superseded) | `lws_` + 256-bit `token_urlsafe` (CLI/MCP). Browser session `lwss_` + 256 bits. Only `SHA-256(token)` is stored, in `principal.token_hash`, and lookup is by hash. Tokens are high-entropy, so an unsalted fast hash is enough. |
| Credential transport | A bearer token is accepted only for kinds `cli`/`mcp`. The cookie is accepted only for kind `browser`. If both are present, `Authorization` wins. Tokens are never accepted in a query string, for HTTP or WS. |
| Human / admin (superseded) | `human` = kind `browser` or `cli`. `admin` = human **and** the `admin` scope. MCP is never human, so human-only endpoints return 403 `HUMAN_REQUIRED` even when the MCP token has the matching scope. |
| MCP tokens (superseded) | The DDL already requires a project binding. The `admin` scope is also rejected (`INVALID_SCOPE`). |
| Token creation (superseded) | Final review hardening: token administration (`POST/GET /tokens`, `DELETE /tokens/{id}`), browser login codes and `GET /doctor` need an **unbound** admin human; a project-bound token that holds `admin` gets 403 `PROJECT_OUT_OF_SCOPE` and the denial is audited. `POST /tokens` also refuses to grant scopes the caller lacks (403 `SCOPE_ESCALATION`), never lets a bound caller mint outside its project, and rejects `admin` on any project-bound token (422 `INVALID_SCOPE`, as for MCP). |
| Bootstrap (superseded) | `POST /auth/bootstrap` compares the request against the secret in `BOOTSTRAP_FILE` with `hmac.compare_digest`. The file is re-read on every call, so rotation needs no restart. A secret shorter than 32 characters, or a missing file, gives 503 `BOOTSTRAP_UNAVAILABLE`. Bootstrap is **repeatable** while the secret file exists, so a host admin can re-login. Failures are rate-limited in process, per client (10 per 60 s per `peer address + hash(User-Agent)`) with a higher global ceiling (100 per 60 s), and audited. On loopback, or behind the reverse proxy, every client shares one peer address, so the User-Agent is the only discriminator and the global ceiling is the real protection; it is a convenience boundary, not a defence against a hostile local process. The result is a `cli` token with all scopes, unbound, TTL 90 days. |
| Browser login (superseded) | `POST /auth/browser-codes` (admin human) issues a 160-bit code with TTL 5–60 s (default 60), stored hashed. `POST /auth/session` consumes it with a conditional `UPDATE … WHERE consumed_at IS NULL AND expires_at > now` inside `BEGIN IMMEDIATE`. It requires an allowed `Origin` (login CSRF) and is rate-limited like bootstrap. |
| Session (superseded) | `principal(kind=browser)` with all scopes and TTL 7 days. No sliding renewal. Cookie `latexws_session`: `HttpOnly; SameSite=Strict; Path=/api`, plus `Secure` when the request scheme is https. Plain HTTP on loopback is the documented local exception. |
| CSRF (superseded) | `X-CSRF-Token` = base64url(HMAC-SHA256(key = session token, msg = `latexws-csrf-v1`)). It is stateless, recomputed from the HttpOnly cookie and compared in constant time. Every cookie-authenticated mutation also needs an `Origin` header that matches the allowlist exactly. `GET /auth/session` (an addition to the spec table) returns the CSRF token again after a page reload and doubles as "who am I". |
| Origin / Host (partly superseded: now `HOST_NOT_ALLOWED` 400 and `CROSS_ORIGIN_FORBIDDEN` 403) | **Any** HTTP or WS request that carries an `Origin` outside `ALLOWED_ORIGINS` is rejected (403 `ORIGIN_NOT_ALLOWED`, or WS close 1008 before accept), whatever its authentication. `Host` must exactly match an `ALLOWED_HOSTS` entry (`host:port`, lowercase), including on `/health`, which protects against DNS rebinding. There is no CORS middleware: the SPA is served same-origin through the proxy or Vite. |
| Logout (superseded) | `DELETE /auth/session` (human) revokes the calling principal: a browser session or a CLI token. It also clears the cookie. |
| Bound tokens (superseded) | A project-bound principal gets 403 `PROJECT_OUT_OF_SCOPE`, not 404, on other projects and on workspace-wide operations. `GET /projects` returns only its own project. |
| Token TTL (superseded) | Created tokens default to 30 days, with a range of 60 s to 365 days. Revocation sets `revoked_at`, and the row is kept for audit. |
| Unregister (superseded) | `principal.project_id` has `ON DELETE CASCADE`, so unregistering a project deletes the tokens bound to it, which effectively revokes them. |

Endpoint permissions (superseded by ADR-0006: there are no admin, unbound or scope requirements; "human" now means "not declared `mcp`", `GET /doctor` is public). Where the spec said "human write", we chose the following:

| Endpoint | Requirement |
|---|---|
| `GET /health` | public (status, version, ready). Returns 503 when the DB is unavailable. |
| `GET /doctor` | admin human + unbound |
| `POST /auth/browser-codes`, `POST/GET /tokens`, `DELETE /tokens/{id}` | admin human + unbound |
| `GET /workspace/directories` | human + `project:read` + unbound |
| `GET /projects`, `GET /projects/{id}`, `WS …/events` | `project:read` (+ binding) |
| `POST /projects` | human + `files:write` + unbound |
| `PATCH /projects/{id}/settings`, `DELETE /projects/{id}` | human + `files:write` (+ binding) |
| `PUT /projects/{id}/trust` | admin human (+ binding) |

**Audit** (auth-failure auditing superseded; events now record `client_kind` and `client_label`). A security-relevant action that succeeds writes its `audit_event` row in the same
transaction as the action. Failures and authorization denials are written in a separate
transaction. Metadata never contains tokens, codes, secrets or document content. Plain 401
responses on ordinary endpoints are not audited, to avoid noise. Failures on the auth endpoints
are audited.

## 4. Errors, logging, limits

- Problem `type` = `urn:latexws:problem:<code-in-kebab-case>`. `code` is the stable key in
  SCREAMING_SNAKE_CASE. Validation errors (`VALIDATION_FAILED`) list `loc/msg/type` only and
  never echo input values, which could be secrets. Unknown routes, wrong methods, malformed
  JSON, an oversized body (413) and unhandled exceptions (opaque 500) all return
  problem+json with `requestId`.
- `X-Request-Id`: an incoming value is reused if it matches `[A-Za-z0-9._-]{1,64}`. Otherwise a
  UUID4 is generated. Every response sets `nosniff`, `Referrer-Policy: no-referrer`,
  `X-Frame-Options: DENY` and `Cache-Control: no-store` (unless a route sets its own).
- Logs are JSON lines on stderr. Uvicorn's access log is disabled in favour of our own, which
  never logs query strings. Redaction covers bearer values, `lws_`/`lwss_` tokens, the session
  cookie, CSRF headers, and `token=`/`secret=`/`password=` pairs (those credentials no longer exist; redaction is harmless and stays). It also covers any log extra
  whose key looks sensitive.
- The default request body limit is 1 MiB (`LATEXWS_MAX_BODY_BYTES`). Asset uploads (M2-02) will
  need a per-route override.

## 5. Workspace and project registry

- `infrastructure/fs/safe_paths.py` is the reusable path module. Paths are relative and
  `/`-separated. It rejects `..`, `.`, empty components, absolute paths and drive letters,
  backslashes, NUL and control characters, and over-long paths (1024 bytes) or components
  (255 bytes). It also rejects the reserved components `.git` and `.latexws`. These are compared
  after NFC + casefold, with trailing dots and spaces and Unicode default-ignorable code points
  removed, any `:stream` suffix dropped, and NTFS 8.3 short names (`GIT~1`, `LATEXW~1`) treated as
  reserved (as Git's `is_hfs_dotgit`/`is_ntfs_dotgit` do). Any component that contains a
  default-ignorable code point (zero-width, bidi controls, BOM, variation selectors, soft hyphen,
  tag characters, ...) is rejected outright (`PATH_INVALID_CHARACTER`); this also refuses
  ZWJ/ZWNJ in legitimate names. Other dot-names are allowed.
- Traversal opens each component relative to the parent directory fd with
  `O_DIRECTORY|O_NOFOLLOW`, so a symlink is never followed, even one swapped in after
  validation. A `realpath` containment check is added on top. New files are created with
  `O_CREAT|O_EXCL|O_NOFOLLOW`.
- `root_relative_path` is stored exactly as the client spelled it, after validation, so it stays
  valid on normalization-sensitive filesystems. `root_key = casefold(NFC(path))` enforces
  uniqueness. Duplicate keys give 409 `PROJECT_ALREADY_REGISTERED`, and an ancestor or
  descendant root gives 409 `PROJECT_ROOT_NESTED`. The overlap check runs before any
  filesystem write and again inside the insert transaction, under an in-process registry lock.
- **Create from template** (`template: "minimal"`) creates only the last path component (the parent
  must exist, otherwise `PARENT_NOT_FOUND`). The target must be new or empty, otherwise
  `DIRECTORY_NOT_EMPTY`. `main.tex` is written with fsync. If the database insert fails, the
  created files and directory are removed. **Register** requires an existing real directory,
  and `rootTex` defaults to `main.tex` when present. Unregistering never deletes files.
- `PATCH settings`: a `rootTex` value must be a regular, non-symlink `.tex` file inside the
  project. `rootTex: null` clears the setting. Any other explicit `null` is a 422.
- The listing skips symlinks, reserved names and invalid names, is sorted by name, and uses an
  opaque cursor.
- `WORKSPACE_DIR` is **never created** outside `DEV_MODE`. When it is missing, project endpoints
  return 503 `WORKSPACE_UNAVAILABLE` and doctor reports an error (DOCKER_DEPLOYMENT §5.2).

## 6. Events

- The in-process bus keeps a sequence per project, an epoch UUID per boot and a ring of 1000
  events per project. Subscription and replay happen under the same lock that assigns sequence
  numbers, so there is no gap between replayed and live events. Publishing is thread-safe
  (`call_soon_threadsafe`) because the sync endpoints run in the threadpool. Events are
  published after commit.
- WS protocol (`latexws_contracts.events`): the client's first message is `subscribe` or
  `resume {epoch,lastSeq}`, within 10 s. The server replies `subscribed {epoch,seq}` followed by
  the replay, or `resync_required {epoch,seq}`. After that come live envelopes, `heartbeat`
  every `LATEXWS_WS_HEARTBEAT_SECONDS` (default 20 s) and `pong` in answer to `ping`. Client
  messages are capped at 4 KiB.
- Close codes: 1008 for Host or Origin rejection (before accept). After accept, the server sends
  `{type:"error",code}` and closes with 4401 (unauthenticated, superseded: never sent), 4403 (forbidden), 4404 (unknown
  project) or 4400 (protocol). *(Superseded by ADR-0006: credentials no longer exist, so there is no
  per-heartbeat re-check; the handshake requires an allowed `Origin`.)* A slow consumer whose queue passes 1000 events gets
  `resync_required`. The stream closes after `project.changed {change:"unregistered"}`.
- `project.changed.data.change` takes one of: `created`, `registered`, `settings`, `trust`,
  `unregistered`.

## 7. Configuration and development defaults

- All settings use the `LATEXWS_` env prefix. List settings accept JSON or comma-separated
  values. Paths default to `<repo>/.data/{workspace,state,artifacts,requests,results}` and
  `.data/secrets/bootstrap.secret` (gitignored; superseded, no secret exists any more). The database is `STATE_DIR/latexws.sqlite`.
- `DEV_MODE=true` creates `.data/workspace` and `.data/results`, and writes a random bootstrap
  secret (mode 0600) when the file is missing. It also serves `/api/v1/docs`. (The random bootstrap secret is superseded by ADR-0006.) Outside dev mode the
  API only creates `state`, `artifacts` and `requests`, the volumes it owns read-write.
- Default `ALLOWED_HOSTS` are `127.0.0.1` and `localhost` on ports `8000`, `5173` and `8080`.
  Default `ALLOWED_ORIGINS` are `http://127.0.0.1:5173`, `http://localhost:5173` and
  `http://127.0.0.1:8080`.
- Doctor reads the worker heartbeat from `RESULTS_DIR/_worker/heartbeat.json`, following the spool
  contract. A heartbeat older than 15 s is reported as `warn`.

## 8. Contracts and OpenAPI

- DTOs are in `latexws_contracts.api`, events and WS messages in `latexws_contracts.events`, and
  problem details in `latexws_contracts.errors`. All use camelCase aliases (`CamelModel`).
  Request models forbid unknown fields.
- The OpenAPI document is served at `/api/v1/openapi.json` and exported offline with
  `uv run python -m latex_api.openapi > packages/api-client/openapi.json`. A test fails when the
  committed file drifts. `operationId`s are explicit camelCase (`listProjects`, …). FastAPI's
  default `HTTPValidationError` is replaced with `ProblemDetails`. Input and output schemas are
  not split (`separate_input_output_schemas=False`), which keeps TS type names stable.

## Consequences / follow-ups

- WebSockets: each principal may hold at most 8 event sockets and 8 LSP sockets
  (`LATEXWS_WS_MAX_CONNECTIONS_PER_PRINCIPAL`); the next one is closed with 4429
  `TOO_MANY_CONNECTIONS` (TRD §8 "limit connections"). *(Superseded by ADR-0006: global caps
  `LATEXWS_WS_MAX_EVENT_CONNECTIONS` = 32 and `LATEXWS_WS_MAX_LSP_CONNECTIONS` = 16.)*
- TexLab can read files outside the project that a document includes (`\input{../x}`,
  `\bibliography{/abs}`), and completion may show labels or keys taken from them. The mapping layer
  never returns their locations or contents (locations outside the root are dropped) and drops
  completion items whose `data`/`detail` name a `file:` URI outside the project, but items that
  carry no location cannot be attributed to a file, so their *labels* may still appear. Closing
  this fully needs TexLab to be sandboxed (read-only mount of the project only), which is out of
  scope.
- The rate limiter (auth rate limiting is superseded by ADR-0006) and event ring live in memory and reset on restart. That is acceptable
  because the API runs as a single process (TRD ADR-02).
- *(Superseded: there are no cookies.)* `Secure` cookies behind a TLS proxy depend on uvicorn trusting `X-Forwarded-Proto` from that
  proxy (`--forwarded-allow-ips`). Remote or TLS deployment is out of MVP scope.
- `pydantic` response models with defaults appear as optional in OpenAPI. If TS ergonomics
  suffer, revisit with serialization-mode schemas.
