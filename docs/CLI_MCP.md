# CLI & MCP Specification · v0.2.0

## 1. Integration principle

The application has a single API. `latexws` is the human/automatable CLI, `latexws-mcp` is the adapter for agents. They share the `python-client` package, not domain/DB nor direct TeX execution. MCP uses the official Python SDK (compatible pin in M0), stdio transport; do not offer a public HTTP MCP in the MVP. Streamable HTTP may be added later with authentication and specific origin validation; no legacy SSE. The stdio process writes exclusively JSON-RPC to stdout, logs to stderr.

## 2. Proposed CLI (Typer/Rich)

| Command | Behavior |
|---|---|
| `instance init / up / down / status` | bootstrap and Docker Compose host; confirmation when stopping; never `down -v` by default |
| `doctor` | API, worker, TeX, TexLab, Git, mounts, version and auth |
| `login / logout` | local profile, tokens and browser code; do not print token in logs |
| `project list / create / open / info / trust` | register/create in shared root, trust only explicit human |
| `file list / read / write / mkdir / rename / delete` | relative paths; write `--if-match` or `--create`, confirm delete |
| `build start / status / cancel / logs` | `--wait`, `--saved-only`, `--follow`, timeout and engine allowlist |
| `pdf download` | artifact id/latest, `--output` host, no overwrite unless `--force` |
| `diagnostics list` | filter source/build/path, location and stale |
| `git status / diff / log / init / stage / unstage / commit` | local, scope, revisions, no remotes |
| `token create / list / revoke` | project-scoped token, TTL, read-only default for MCP |
| `profile add / list / remove` | `add NAME --token-stdin`: store an existing token (stdin only, validated through `/auth/session`, 0600/keyring, no secret printed); see MCP_CLIENTS.md |
| `proposal list / show / approve / reject` | exact human review with digest and diff |
| `mcp serve` | host alias to the stdio process; requires MCP extra |

Target usage examples (not executable until implementation):

```bash
latexws project create --name thesis --path thesis
latexws project list --json
latexws file read --project thesis --path main.tex --json
latexws file write --project thesis --path main.tex --from ./main.tex --if-match "$BASE_HASH"
latexws build start --project thesis --wait --json
latexws build logs --project thesis --build "$BUILD_ID" --follow
latexws pdf download --project thesis --output ./thesis.pdf
latexws diagnostics list --project thesis --json
latexws token create --kind mcp --project thesis --scope project:read --scope builds:read --ttl 7d --profile thesis-agent
```

`--project` accepts UUID or unambiguous alias, resolved via API; `--json` returns one object per command (NDJSON only `--follow --json`); logs/progress to stderr; `--quiet`, `--no-color`, `--timeout`, `--profile`. Exit codes: 0 success, 1 generic failure, 2 usage, 3 auth, 4 missing, 5 conflict, 6 build failed, 7 timeout/canceled, 8 service unavailable. `--wait` returns terminal exit; `start` async returns acceptance and build_id. Ctrl+C leaves the job alive unless `--cancel-on-interrupt`. Client retries only idempotent operations; no auto apply on 412.

Profiles in `~/.config/latexws/` or the XDG/OS-equivalent directory, loopback base URL by default, token stored in keyring if available or in a protected file 0600/ACL; do not include it in shared commands or repo. API version check before mutating. CLI lifecycle uses fixed-argv subprocess and explicit installation `cwd`; do not invoke Docker from API or MCP. `doctor` does not print secrets.

## 3. MCP resources/tools

| Tool | Minimum parameters | Scope / effect |
|---|---|---|
| `get_project` | project_id | project:read, metadata |
| `list_files` | project_id, parent, cursor | project:read |
| `read_file` | project_id, path | project:read, text/baseHash |
| `get_diagnostics` | project_id, build_id?, path? | project:read; filter build scope |
| `get_bibliography` | project_id, query?, cursor? | project:read |
| `get_build` | project_id, build_id | builds:read |
| `get_build_logs` | project_id, build_id, offset, limit | builds:read, bounded |
| `get_pdf_metadata` | project_id, artifact_id? | builds:read, no raw large PDF |
| `propose_patch` | project_id, path, base_hash, unified_diff, idempotency_key | patches:propose, no file mutation |
| `get_proposal` | project_id, proposal_id | proposer scope |
| `apply_patch` | project_id, proposal_id, patch_digest | patches:apply, approved only |
| `start_build` | project_id, idempotency_key | builds:run + human trust |
| `cancel_build` | project_id, build_id | builds:run + trust |
| `get_git_status` | project_id | git:read + trust |

Resource templates `latexws://projects/{projectId}/files/{encodedPath}`, `.../diagnostics`, `.../builds/{buildId}`; dynamic list/pagination; same scopes, no bypass; use read tools for large files. Optional prompts `review_latex_errors`, `review_document_patch`: guide review, do not order command execution or replace approval. Do not expose `exec`, direct file write, arbitrary fetch, Git commit or trust change. Tools announce readOnly/destructive annotations according to real effect (hints are not authorization control). Structured results with status, data, error code and retryable; mark content as untrusted. Limit response to 64 KiB or paginate; never dump secrets or unsaved buffers.

### Patch process

1. Agent reads saved version and base hash; proposes a unified diff of a single existing file, without fuzz or binaries.
2. API validates scope, path, hash and format, saves proposal/digest with 15 min TTL and notifies UI.
3. Human reviews exact diff, path and actor; approves digest/baseHash (or rejects). Self-approval by the agent is not allowed, nor using an MCP token on the approval endpoint.
4. Agent checks status; calls apply with approved digest, scope and same principal; if there is a dirty draft, different hash, TTL, revocation or proposal modification, 409/403 without writing. Apply CAS atomically; `document.changed` event and audit.
5. User with clean tab sees the update; dirty is not overwritten. Agent may start a build with independent scope and trust; obtains diagnostics and proposes another iteration with new approval.

There is no batch approval, multi-file patches or arbitrary commands. An agent without scopes cannot self-elevate privileges. If the agent has direct host access through other tools, this MCP does not restrict it; the policy applies to operations of this app. Logs/sources may contain prompt injection; treat as data.

### Example client configuration

Illustrative format for clients that support `mcpServers` configuration (adapt to client/version and validate during M0):

```json
{
  "mcpServers": {
    "latex-workspace": {
      "command": "latexws-mcp",
      "args": ["--profile", "thesis-agent", "--transport", "stdio"]
    }
  }
}
```

For Codex/Claude Code, use their stdio registration mechanism with an absolute executable if PATH differs, `--profile` not a literal secret. Test discovery, resource read, tools call, permissions and stdout framing. Do not claim the generic configuration applies identically to all clients. The MCP profile token is never admin; do not unnecessarily inherit API keys from other processes. Logs redacted; connection errors are not confused with MCP results.

## 4. Tests and acceptance

- API contract parity: CLI and MCP read same ETag, build_id, diagnostics, errors; integration with real API and SQLite.
- MCP handshake/list/tools/read, schema and error propagation via SDK client; real smoke test in Codex/Claude Code with documented version; revocation/expiry and tool disabled.
- Negative tests: project out of scope, path traversal, direct access to PUT with MCP token, digest replay, altered diff, dirty buffer, stale baseHash, approval from agent, sensitive logs, oversized patch.
- CLI: exit codes, parseable JSON/NDJSON, no colors in JSON mode, Ctrl+C and timeouts, invalid profile, `--help`, Unicode paths, clean installation on host.

Reference: [MCP Python SDK](https://py.sdk.modelcontextprotocol.io/), [MCP specification](https://modelcontextprotocol.io/specification/), [Typer](https://typer.tiangolo.com/).
