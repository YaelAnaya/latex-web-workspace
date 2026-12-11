# ADR-0006 · Local-only access model, no authentication

**Status:** accepted · **Date:** 2026-12-11 · **Scope:** `apps/api` (`AccessGuardMiddleware`, migration `0002_local_access`), `apps/web`, `apps/cli`, `apps/mcp`, `packages/{contracts,python-client,api-client}`, `compose.yaml`, `infra/proxy/`

**Supersedes in part:** [ADR-0001](ADR-0001-foundation.md) section 3 (authentication and authorization: tokens, bootstrap, browser login, sessions, CSRF, scopes, audit of auth failures), the WebSocket close codes 4401 and credential re-check in section 6, and the per-principal WebSocket cap in "Consequences". [ADR-0003](ADR-0003-docker.md): the `bootstrap` Compose secret, `LATEXWS_BOOTSTRAP_FILE`, the bootstrap check in section 4 and the `.env` entries for the bootstrap file. [ADR-0002](ADR-0002-frontend.md) auth guard, `/login` route and CSRF handling in the API client.

## Context

The product is a personal, single-user installation on one machine: one person, a handful of
trusted projects, one Docker Compose stack or one dev stack bound to loopback. ADR-0001 built a
full credential system for it (installation secret, admin and MCP bearer tokens, one-use browser
codes, cookie sessions, CSRF, scopes, project binding, auth rate limiting). In practice that
machinery protected little: whoever can read the bootstrap secret or the CLI token store can also
read and write the workspace files directly, and every login step added friction for the only
user. It also gave a false impression that an agent was confined by its token, while an agent with
shell access is confined by nothing.

The product owner decided to remove authentication entirely and to rely on a local-only,
same-origin access model. What remains necessary is protection against the things a local server
can actually suffer from: web pages opened in the same browser that try to reach the loopback
server, and DNS rebinding.

## Decision

**There is no authentication.** No bootstrap secret, tokens, login codes, sessions, cookies, CSRF
tokens, scopes or login page. Access is limited by where the server listens and by what a browser
is willing to send to it.

### 1. Reachability

- Dev: the API binds `127.0.0.1`. Docker: only the web proxy is published, on
  `127.0.0.1:${WEB_PORT}`; the API stays on the internal network and has no published port.
- The product must **never be exposed beyond loopback**: no LAN publishing, no reverse proxy or
  tunnel to the internet. Doing so needs a new ADR with real authentication and TLS.

### 2. One middleware, `AccessGuardMiddleware`

| Rule | Effect |
|---|---|
| Exact `Host` allowlist on every HTTP and WS request | otherwise 400 `HOST_NOT_ALLOWED` |
| HTTP `Origin`, when present, must exactly equal an allowed origin (Docker: `http://127.0.0.1:8080`, `http://localhost:8080`; dev through Vite: `http://127.0.0.1:5173`, `http://localhost:5173`) | otherwise 403 `CROSS_ORIGIN_FORBIDDEN` |
| `Sec-Fetch-Site`, when present, must be `same-origin` or `none` | otherwise 403 `CROSS_ORIGIN_FORBIDDEN` |
| Mutations (POST, PUT, PATCH, DELETE) must send `Content-Type: application/json`, even without a body | otherwise 415 `UNSUPPORTED_MEDIA_TYPE` |
| `multipart/form-data` only on the asset upload route `POST /api/v1/projects/{id}/files`, which additionally requires (an allowed `Origin`) or (no `Origin` and no `Sec-Fetch-Site`) | otherwise rejected |
| WebSockets (events, LSP): `Origin` must be present and exactly allowed | rejected before accept (HTTP 403 on the handshake, or close 1008) |
| No CORS: the API never sends `Access-Control-*` headers; nginx adds none and the Vite dev/preview servers run with `cors: false` (Vite would otherwise allow other loopback origins) | cross-origin scripts cannot read responses |
| Requests with neither `Origin` nor `Sec-Fetch-Site` (CLI, MCP adapter, `curl`) | allowed |

### 3. Threat model: what these rules defend

- **Malicious website in the user's browser.** A cross-site page can fire requests at
  `127.0.0.1:8080` but cannot read the answers (no CORS) and cannot make them useful:
  - To send `Content-Type: application/json` it needs a CORS preflight, which the server never
    answers positively, so the browser blocks the request. A "simple" cross-site POST (form post,
    `text/plain`, `fetch` with `no-cors`) cannot carry `application/json`, so the middleware
    returns 415 and nothing runs.
  - Browsers always send `Origin` on cross-origin requests and on every WebSocket handshake. A
    foreign Origin is refused exactly (no wildcard, no suffix match); a WebSocket without
    `Origin` is refused, because a browser never omits it.
  - `Sec-Fetch-Site` catches the `no-cors` GETs that carry no `Origin`, such as `<img>`,
    `<script>` or `<link>` embeds: a modern browser labels them `cross-site` or `same-site`, and
    both are rejected. `same-site` is rejected on purpose, because a different port on
    `localhost` (another dev server, a hostile local web app) is same-site with the API.
- **CSRF.** With no cookies there is no ambient credential to ride, and the Content-Type, Origin
  and Sec-Fetch-Site rules above stop a foreign page from mutating anything. This is why CSRF
  tokens could be removed.
- **DNS rebinding.** A hostile domain re-pointed at `127.0.0.1` still sends `Host: evil.example`,
  which is not in the exact `Host` allowlist, so every request, including `/health`, gets 400.
- **Reading responses cross-origin.** Responses carry no CORS headers and cross-origin requests
  are refused before they reach a route, so another origin cannot read data either.

### 4. Threat model: what is NOT defended

- **Any local process, and any other OS user on the same machine, can use the API.** Requests
  without `Origin` and `Sec-Fetch-Site` are allowed by design (the CLI and MCP adapter look like
  that). This is equivalent to being able to read and write the workspace files, which such a
  process or user can already do. The assumption is a single-user machine.
- **Client identity is self-declared.** `X-Latexws-Client` (`web|cli|mcp`), `X-Latexws-Client-Label`
  and `X-Latexws-Client-Id` are chosen by the caller. They exist for audit trails, event
  `origin` and UX (who proposed this patch). They are not a security control.
- **Agent constraints are tool-surface only.** The MCP adapter binds one project (`--project`) and
  offers only the tools enabled by `--allow-*` flags. An agent that also has shell access can call
  the HTTP API directly, exactly as it can edit the files on disk; the MCP flags constrain the
  agent's tool surface, not the machine.
- **API guard rails are best effort, not a boundary.** The API refuses "human" operations from a
  caller that declares itself `mcp` (403 `HUMAN_REQUIRED`), requires `web` for editor lease,
  drafts and session (403 `BROWSER_REQUIRED`), keeps proposal ownership by client key
  (`SELF_APPROVAL_FORBIDDEN`, `PROPOSAL_CLIENT_MISMATCH`) and shows `mcp` callers only their own
  proposals. All of these depend on the caller telling the truth, so they protect against
  mistakes by a well-behaved adapter, not against a hostile one.
- Remote or multi-user use, a shared machine, LAN access and TLS are out of scope.

### 5. Client identity headers

| Header | Meaning |
|---|---|
| `X-Latexws-Client: web\|cli\|mcp` | default `web` when an allowed `Origin` is present, else `cli`; invalid value gives 422 `CLIENT_INVALID` |
| `X-Latexws-Client-Label` | optional, 1 to 100 printable characters; shown in activity and proposals |
| `X-Latexws-Client-Id` | optional UUID, one per process; the MCP adapter generates a random one per `latexws-mcp` process; scopes idempotency keys and proposal ownership |

The "client key" is the client id if sent, otherwise the kind string. Event `origin` maps
web to `ui`, cli to `cli`, mcp to `mcp`.

### 6. Agent safety lives in the MCP adapter

`latexws-mcp --project <id|name> [--allow-propose] [--allow-apply] [--allow-build]
[--allow-git-read] [--label NAME] [--base-url URL] [--profile NAME]`. The default tool list is
read-only; tools that are not allowed are not listed. There is never an approve, reject, trust,
write or commit tool. Approving a proposal happens only in the web UI or with
`latexws proposal approve`. Details in [CLI_MCP.md](../CLI_MCP.md) and
[MCP_CLIENTS.md](../MCP_CLIENTS.md).

### 7. Removed

Bootstrap secret and `LATEXWS_BOOTSTRAP_FILE`; Compose `secrets:`; API and CLI tokens
(`lws_`) and `/tokens*`; browser login codes and `/auth/*`; sessions, the `latexws_session` cookie
and the `/login` route; CSRF; scopes and project-bound principals; auth rate limiting;
`LATEXWS_SESSION_TTL_SECONDS`, `LATEXWS_BOOTSTRAP_TOKEN_TTL_SECONDS`; the per-principal WebSocket
cap. The CLI loses `login`, `logout` and `token *`; profiles keep only a base URL and a default
project. There is no 401 anywhere; exit code 3 now means "forbidden" (403).

Replaced by global WebSocket caps: `LATEXWS_WS_MAX_EVENT_CONNECTIONS` (default 32) and
`LATEXWS_WS_MAX_LSP_CONNECTIONS` (default 16); beyond them the socket is closed with 4429
`TOO_MANY_CONNECTIONS`. Unknown old environment variables are ignored. `GET /api/v1/doctor` is
public. The event WebSocket now requires an allowed `Origin`, so the CLI and MCP adapter cannot
use it and poll REST instead.

### 8. Unchanged

Path safety (ADR-0001 section 5), trusted-project gating of builds, TexLab and Git (trust is
toggled without authentication from the UI or CLI, as an explicit human action with confirmation
in the UI), worker isolation (no network, no secrets), TexLab with an empty `PATH`, the Git policy
([ADR-0005](ADR-0005-git-policy.md)), proposals (digest, `baseHash`, TTL, CAS, dirty-buffer
check), ETag and `If-Match` CAS, editor lease and drafts (the lease is keyed by generation, no
principal), and every size and rate limit other than auth rate limiting.

### 9. Data model

Alembic revision `0002_local_access` (down revision `0001_initial`) drops `principal` and
`browser_login_code`; renames `build.principal_id` to `client_id`; drops
`editor_lease.principal_id`; replaces `patch_proposal.proposer_id` with `client_id`,
`client_kind`, `client_label` and `approved_by` with `approved_by_kind`, `approved_by_label`;
replaces `audit_event.principal_id` with `client_kind`, `client_label`. Existing data is kept
(kind and label are copied from the old principal; kind `browser` becomes `web`).
[schema.sql](../schema.sql) is the reference schema at head. See
[BACKEND_SCHEMA.md](../BACKEND_SCHEMA.md).

## Consequences

- No login, no secret to create or rotate, no token to paste into an agent configuration: the
  first run is `docker compose up -d --build` (or `dev.py --web`) and opening the page.
- The security of the installation rests on the loopback boundary and on the single-user machine
  assumption. If either stops being true (shared host, port forwarded, container published on
  `0.0.0.0`), the API is open to whoever can reach it. The README and DOCKER_DEPLOYMENT
  warn about this.
- An agent is as powerful as the other tools its host gives it. The `--allow-*` flags make the
  MCP surface small and predictable but are not a sandbox.
- Audit records identify a client kind and label, not a person or a verified agent.
- Proposal ownership is by client key; two MCP processes cannot see or apply each other's
  proposals, and an approved proposal can only be applied by the client that proposed it.
- Tokens stored by earlier versions (keyring entries, profile files) are no longer used; they can
  be deleted manually.
- Browser-only access to the event and LSP sockets means CLI and MCP `--follow` features rely on
  polling.

## Alternatives considered

1. **Keep tokens for CLI and MCP, drop only the browser login.** Rejected: any local process that
   can read the token file can already edit the workspace, so the tokens bought little, and agent
   configuration stayed awkward.
2. **A static per-installation secret in a header (shared by browser, CLI and MCP).** Rejected for
   the same reason, plus it would have to reach the SPA, which is exactly the problem the cookie
   session solved.
3. **Unix domain socket or OS-level peer credentials.** Would restrict the API to the same OS
   user, but does not fit the browser and Docker proxy setup. Revisit if multi-user hosts
   become a requirement.
4. **Accept `same-site` in `Sec-Fetch-Site`.** Rejected: another port on `localhost` is
   same-site with the API.
5. **CORS with an allowlist.** Rejected: the SPA is same-origin through the proxy or Vite, so CORS
   would only add a way to be wrong.
6. **Per-tool capability tokens for agents.** Rejected as security theatre once the agent host
   has shell access; the adapter flags provide the same tool-surface narrowing without secrets.
