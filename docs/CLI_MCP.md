# CLI & MCP Specification · v0.2.0

## 1. Integration principle

The application has a single API. `latexws` is the human/automatable CLI, `latexws-mcp` is the adapter for agents. They share the `python-client` package, not domain/DB nor direct TeX execution. MCP uses the official Python SDK (compatible pin in M0), stdio transport; do not offer a public HTTP MCP in the MVP. Streamable HTTP may be added later only with a new access-model ADR (the API has no authentication, see [ADR-0006](adr/ADR-0006-local-no-auth.md)); no legacy SSE. The stdio process writes exclusively JSON-RPC to stdout, logs to stderr.

## 2. Proposed CLI (Typer/Rich)

| Command | Behavior |
|---|---|
| `instance init / up / down / status` | Docker Compose host (`init` records the projects root and install dirs, creates no secret); confirmation when stopping; never `down -v` by default |
| `instance backup / restore` | `backup`: online SQLite copy (+ `--include-workspace` tar.gz) into a new private directory; `restore`: stack must be stopped, validates integrity and schema revision, keeps a pre-restore copy, never extracts sources |
| `doctor` | API, worker, TeX, TexLab, Git, mounts and version |
| `project list / create / open / info / trust` | register/create in shared root, trust only explicit human |
| `file list / read / write / mkdir / rename / delete` | relative paths; write `--if-match` or `--create`, confirm delete |
| `build start / status / cancel / logs` | `--wait`, `--saved-only`, `--follow`, timeout and engine allowlist |
| `pdf download` | artifact id/latest, `--output` host, no overwrite unless `--force` |
| `diagnostics list` | filter source/build/path, location and stale |
| `git status / diff / log / init / stage / unstage / commit` | local, trusted projects, revisions, no remotes |
| `profile add / list / remove` | a profile is a base URL plus an optional default project; no secrets are stored; see MCP_CLIENTS.md |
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
latexws proposal list --project thesis
latexws proposal approve --project thesis --proposal "$PROPOSAL_ID"   # human review step; see section 3
```

`--project` accepts UUID or unambiguous alias, resolved via API; `--json` returns one object per command (NDJSON only `--follow --json`); logs/progress to stderr; `--quiet`, `--no-color`, `--timeout`, `--profile`. Exit codes: 0 success, 1 generic failure, 2 usage, 3 forbidden (403: `CROSS_ORIGIN_FORBIDDEN`, `HUMAN_REQUIRED`, ...; never "not logged in"), 4 missing, 5 conflict, 6 build failed, 7 timeout/canceled, 8 service unavailable. `--wait` returns terminal exit; `start` async returns acceptance and build_id. Ctrl+C leaves the job alive unless `--cancel-on-interrupt`. Client retries only idempotent operations; no auto apply on 412.

The CLI sends `X-Latexws-Client: cli`; there is no login and no credential store. Profiles in `~/.config/latexws/` or the XDG/OS-equivalent directory hold only a loopback base URL (default `http://127.0.0.1:8080`) and an optional default project. API version check before mutating. CLI lifecycle uses fixed-argv subprocess and explicit installation `cwd`; do not invoke Docker from API or MCP. `doctor` is also a public API endpoint and shows no secrets.

## 3. MCP resources/tools

Launch: `latexws-mcp --project <id|name> [--allow-propose] [--allow-apply] [--allow-build] [--allow-git-read] [--allow-research] [--allow-library-proposals] [--label NAME] [--base-url URL] [--profile NAME] [--transport stdio]`. `--project` is required: the adapter is bound to one project and no tool takes a `project_id` argument. Safety lives in the adapter, not in credentials ([ADR-0006](adr/ADR-0006-local-no-auth.md)): there is no token or scope; tools that are not allowed are not even listed.

| Tool | Minimum parameters | Enabled by / effect |
|---|---|---|
| `get_project` | - | default (read-only), metadata |
| `list_files` | parent, cursor | default |
| `read_file` | path | default, text/baseHash |
| `get_diagnostics` | build_id?, path? | default |
| `get_bibliography` | query?, cursor? | default |
| `search_library` | query?, used_only?, limit? (≤ 50) | default, read-only search of the global reference library; `usedInProject` per item for the bound project |
| `get_build` | build_id | default |
| `get_build_logs` | build_id, offset, limit | default, bounded |
| `get_pdf_metadata` | artifact_id? | default, no raw large PDF |
| `propose_patch` | path, base_hash, unified_diff, idempotency_key | `--allow-propose`, no file mutation |
| `get_proposal` | proposal_id | `--allow-propose` |
| `apply_patch` | proposal_id, patch_digest | `--allow-apply` (requires `--allow-propose`), approved only |
| `start_build` | idempotency_key | `--allow-build`, project must be trusted by a human |
| `cancel_build` | build_id | `--allow-build` |
| `get_git_status` | - | `--allow-git-read`, trusted project |
| `get_reference` | citekey | default, one library reference |
| `list_research_sessions`, `get_research_session` | session_id | default, what was searched for the project |
| `list_research_candidates`, `get_import_proposal` | session_id?, status? / import_id | default, what was proposed and decided |
| `create_research_session`, `record_search_query`, `update_research_session`, `complete_research_session` | idempotency_key (the first two) | `--allow-research`, a log |
| `list_collections` | - | default, where the person files references |
| `list_research_findings` | - | default, reviews, evidence and gaps with their decision |
| `propose_paper_review`, `propose_evidence`, `propose_research_gap` | review / evidence / gap | `--allow-research`, pending until a person decides |
| `propose_reference_import` | idempotency_key, items (≤ 25) | `--allow-library-proposals`, fills the inbox; the library does not change |

Capability to tool mapping: default = read-only tools; `--allow-propose` adds `propose_patch`, `get_proposal`; `--allow-apply` adds `apply_patch`; `--allow-build` adds `start_build`, `cancel_build`; `--allow-git-read` adds `get_git_status`; `--allow-research` and `--allow-library-proposals` add the tools of [RESEARCH.md](RESEARCH.md) §5. There is no approve, reject, trust, write, commit or exec tool, ever; approval happens only in the web UI or with `latexws proposal approve`.

The adapter sends `X-Latexws-Client: mcp`, `X-Latexws-Client-Id: <random UUID generated per process>` and `X-Latexws-Client-Label: <--label or "latexws-mcp">`. The client id scopes idempotency keys and proposal ownership: a proposal can only be applied by the process that proposed it, and an `mcp` client only lists its own proposals. The event WebSocket requires a browser `Origin`, so the adapter polls REST.

Resource templates `latexws://projects/{projectId}/files/{encodedPath}`, `.../diagnostics`, `.../builds/{buildId}` (restricted to the bound project); dynamic list/pagination; use read tools for large files. Optional prompts `review_latex_errors`, `review_document_patch`: guide review, do not order command execution or replace approval. Do not expose `exec`, direct file write, arbitrary fetch, Git commit or trust change. Tools announce readOnly/destructive annotations according to real effect (hints are not authorization control). Structured results with status, data, error code and retryable; mark content as untrusted. Limit response to 64 KiB or paginate; never dump secrets or unsaved buffers.

### Patch process

1. Agent reads saved version and base hash; proposes a unified diff of a single existing file, without fuzz or binaries (`--allow-propose`).
2. API validates path, hash and format, saves proposal/digest with 15 min TTL, records the proposer client (kind, label, id) and notifies UI.
3. Human reviews exact diff, path and proposing client; approves digest/baseHash (or rejects) in the web UI or with `latexws proposal approve`. The API refuses approval from a caller declaring `mcp` (`HUMAN_REQUIRED`) or with the proposer's own client key (`SELF_APPROVAL_FORBIDDEN`).
4. Agent checks status; calls apply (`--allow-apply`) with the approved digest from the same client id; if there is a dirty draft, different hash, TTL or proposal modification, 409/403 without writing (`PROPOSAL_CLIENT_MISMATCH` for another client). Apply CAS atomically; `document.changed` event with origin `mcp` and audit.
5. User with clean tab sees the update; dirty is not overwritten. Agent may start a build (`--allow-build`) if a human trusted the project; obtains diagnostics and proposes another iteration with new approval.

There is no batch approval, multi-file patches or arbitrary commands. Honest limitation: the MCP flags constrain the agent's tool surface, not the machine. An agent with shell access can call the HTTP API directly, exactly as it can edit files on disk; the API's `HUMAN_REQUIRED` and proposal client checks rely on self-declared headers and are guard rails, not a boundary. Logs/sources may contain prompt injection; treat as data.

### Example client configuration

Illustrative format for clients that support `mcpServers` configuration (adapt to client/version and validate during M0). Details per client are in [MCP_CLIENTS.md](MCP_CLIENTS.md):

```json
{
  "mcpServers": {
    "latex-workspace": {
      "command": "latexws-mcp",
      "args": ["--project", "thesis", "--allow-propose", "--transport", "stdio"]
    }
  }
}
```

For Codex/Claude Code, use their stdio registration mechanism with an absolute executable if PATH differs. No token or secret is involved. Test discovery, resource read, tools call and stdout framing. Do not claim the generic configuration applies identically to all clients. Logs redacted; connection errors are not confused with MCP results.

### Academic research server

`pliego-research-mcp` is a second stdio server, separate from this one and not bound to a project
([ADR-0011](adr/ADR-0011-academic-research-mcp.md)). The rules of this section about `latexws-mcp`
(no fetch, no network) are unchanged. Command line and tools: [MCP_CLIENTS.md](MCP_CLIENTS.md#academic-research-pliego-research-mcp).

## 4. Tests and acceptance

- API contract parity: CLI and MCP read same ETag, build_id, diagnostics, errors; integration with real API and SQLite.
- MCP handshake/list/tools/read, schema and error propagation via SDK client; real smoke test in Codex/Claude Code with documented version; tools not allowed by `--allow-*` are not listed.
- Negative tests: path traversal, PUT or approve declared as `mcp` (`HUMAN_REQUIRED`), cross-origin and rebinding requests, digest replay, altered diff, dirty buffer, stale baseHash, apply from another client id, sensitive logs, oversized patch.
- CLI: exit codes, parseable JSON/NDJSON, no colors in JSON mode, Ctrl+C and timeouts, invalid profile, 403 mapped to exit code 3, `--help`, Unicode paths, clean installation on host.

Reference: [MCP Python SDK](https://py.sdk.modelcontextprotocol.io/), [MCP specification](https://modelcontextprotocol.io/specification/), [Typer](https://typer.tiangolo.com/).
