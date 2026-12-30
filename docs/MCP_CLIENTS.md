# MCP client registration · latexws-mcp

`latexws-mcp` is the stdio MCP server of LaTeX Web Workspace (spec: [CLI_MCP.md](CLI_MCP.md) §3).
It is an adapter over the HTTP API. There is **no authentication** ([ADR-0006](adr/ADR-0006-local-no-auth.md)):
no token, no profile secret, no environment variable to set. What an agent may do is decided when
you launch the adapter, through the project binding and the `--allow-*` flags; the API still
enforces path safety, trust, human approval and dirty editor buffers.

- SDK: official MCP Python SDK, pinned `mcp==2.3.0` (`apps/mcp/pyproject.toml`). 2.x renamed
  `FastMCP` to `MCPServer` (`mcp.server.mcpserver`).
- Transport: **stdio only**. `--transport` anything else is a usage error (exit 2). stdout carries
  only JSON-RPC; logs go to stderr (`--log-level`, default `WARNING`).
- Resources: templates `latexws://projects/{projectId}/files/{encodedPath}`,
  `latexws://projects/{projectId}/diagnostics`, `latexws://projects/{projectId}/builds/{buildId}`
  plus a paginated `resources/list`, all limited to the bound project. Prompts:
  `review_latex_errors`, `review_document_patch`.
- Results: `{status, data, error:{code,message,retryable,category}, truncated, untrusted}` as
  structured content and JSON text, `isError` on failure, at most 64 KiB per result. File text,
  logs and diagnostics are flagged in `untrusted.fields` (data, not instructions).

## 1. Command line and capabilities

```text
latexws-mcp --project <id|name> [--allow-propose] [--allow-apply] [--allow-build] \
            [--allow-git-read] [--allow-research] [--allow-library-proposals] [--label NAME] [--base-url URL] [--profile NAME] [--transport stdio]
```

- `--project` is **required**. The adapter is bound to that project (UUID or unambiguous name) and
  no tool takes a `project_id` argument.
- `--base-url` defaults to the `--profile` base URL, else `http://127.0.0.1:8080`. A profile holds
  only a base URL and a default project, never a secret.
- `--label NAME` is shown in the activity log and in proposals (default `latexws-mcp`).
- Tools that are not allowed are **not listed** at all.

| Capability | Flag | Tools |
|---|---|---|
| read (default) | none | `get_project`, `list_files`, `read_file`, `get_diagnostics`, `get_bibliography`, `search_library`, `get_reference`, `list_collections`, `list_research_sessions`, `get_research_session`, `list_research_candidates`, `get_import_proposal`, `list_research_findings`, `get_build`, `get_build_logs`, `get_pdf_metadata` |
| propose | `--allow-propose` | adds `propose_patch`, `get_proposal` |
| apply | `--allow-apply` (needs `--allow-propose`) | adds `apply_patch` (approved proposals only) |
| build | `--allow-build` | adds `start_build`, `cancel_build` (the project must also be trusted by a human) |
| git read | `--allow-git-read` | adds `get_git_status` |
| research | `--allow-research` | adds `create_research_session`, `record_search_query`, `update_research_session`, `complete_research_session` (a log: no reference or file changes) and `propose_paper_review`, `propose_evidence`, `propose_research_gap` (a human decides on each in the project's Research page) |
| library proposals | `--allow-library-proposals` | adds `propose_reference_import` (a human accepts each reference in Library → Proposals) |

There is **no approve, reject, trust, write, commit, fetch or exec tool**, whatever the flags.
A human approves a proposal in the web UI or with `latexws proposal approve`; then the agent can
`apply_patch` the approved digest.

Each `latexws-mcp` process sends `X-Latexws-Client: mcp`, a random `X-Latexws-Client-Id` UUID
generated at startup and `X-Latexws-Client-Label`. The id scopes idempotency keys and proposal
ownership: a proposal can be applied only by the process that created it, and an `mcp` client
lists only its own proposals. Research sessions, candidates and imports belong to the bound project
instead, so another process can resume them. Restarting the adapter therefore gives it a new identity; the old
proposals stay reviewable by a human but cannot be applied by the new process (propose again).

The easiest way to get a command and a config snippet is **Settings > Agents (MCP)** in the web UI:
pick a project and the capabilities, and copy the generated snippet for your client.

### Honest limitation

The flags constrain the agent's **tool surface**, not the machine. An agent that also has shell
access can call the HTTP API on `127.0.0.1` directly, exactly as it can edit your files on disk.
Client identity headers are self-declared, so the API's guard rails (`HUMAN_REQUIRED`, proposal
client checks) stop a well-behaved adapter, not a hostile process. Give an agent shell access only
to projects you would let it edit anyway, and keep the stack on loopback.

Use an absolute path to the executable if the client's `PATH` differs from your shell's
(`which latexws-mcp`, or `<venv>/bin/latexws-mcp`). `latexws mcp serve` is an alias that execs it.
If the API is not on `http://127.0.0.1:8080` (for example the dev stack, whose API listens on `http://127.0.0.1:8000`), pass
`--base-url`.

## 2. Claude Code

```bash
claude mcp add latex-workspace -- latexws-mcp --project thesis --allow-propose
# "--" separates claude's options from the server command and its arguments
claude mcp add --scope user latex-workspace -- \
  /abs/path/latexws-mcp --project thesis --allow-propose --allow-build --label "claude-code"
claude mcp list          # health check: should print "✔ Connected"
claude mcp get latex-workspace
claude mcp remove latex-workspace
```

Scopes: `local` (default, private to you in the current project), `project` (writes a shared
`.mcp.json`; Claude Code asks for approval before running it) and `user`. Syntax verified with
Claude Code 2.1.323 (`claude mcp add --help`). `--transport stdio` is the default and may be
omitted.

## 3. Codex

`codex mcp add latex-workspace -- latexws-mcp --project thesis --allow-propose`
writes this to `$CODEX_HOME/config.toml` (default `~/.codex/config.toml`), or add it by hand:

```toml
[mcp_servers.latex-workspace]
command = "/abs/path/latexws-mcp"
args = ["--project", "thesis", "--allow-propose"]
```

Generated by Codex CLI 0.172.0 (checked against an isolated `CODEX_HOME`).

## 4. Claude Desktop and generic `mcpServers` JSON

For Claude Desktop (`claude_desktop_config.json`) and other clients that read an `mcpServers`
object (adapt to the client and version; this is not guaranteed to be identical everywhere):

```json
{
  "mcpServers": {
    "latex-workspace": {
      "command": "/abs/path/latexws-mcp",
      "args": ["--project", "thesis", "--allow-propose", "--label", "claude-desktop"]
    }
  }
}
```

A read-only agent is the same snippet without any `--allow-*` flag. Do not add environment
variables for credentials: there are none.

## 5. Operating notes

- Errors: a failed operation is a normal tool result with `isError: true` and a stable code
  (`CROSS_ORIGIN_FORBIDDEN`, `HUMAN_REQUIRED`, `BASE_HASH_STALE`, `DIRTY_DOCUMENT`,
  `PROPOSAL_NOT_APPROVED`, `PROPOSAL_CLIENT_MISMATCH`, `PROJECT_NOT_TRUSTED`, ...).
  `error.category` is `api`, `validation`, `connection`, `timeout` or `internal`;
  `connection`/`timeout` mean the API could not be reached and say nothing about the operation
  itself.
- Patch flow: `read_file` (note `baseHash`) -> `propose_patch` -> a human approves the exact digest in
  the web UI or with `latexws proposal approve` -> `get_proposal` shows `approved` ->
  `apply_patch` with the approved digest. A dirty editor buffer or draft, a changed file, an
  expired proposal or a different adapter process make `apply_patch` fail without writing.
- If the agent host also has shell/file tools, this MCP server does not restrict them; the flags
  cover the tool surface of this adapter only (see the limitation above).
- Debugging: run `latexws-mcp --project NAME --log-level DEBUG` from a terminal and pipe
  JSON-RPC lines to it; everything diagnostic is on stderr.

## 6. Smoke test results (honest status)

Run on 2026-12-10, **before** the removal of authentication (ADR-0006), against a standalone API
instance (tmp workspace, thesis fixture) with a token-based profile. The registration mechanics
below are unchanged; the command line shown there used `--profile` and has since been replaced by
the `--project`/`--allow-*` form. The no-auth adapter has not yet been re-smoke-tested with the
real clients.

| Client | Version | Result |
|---|---|---|
| Claude Code | 2.1.323 | `claude mcp add -s local ...` + `claude mcp list` -> `latex-workspace: ... - ✔ Connected` (initialize handshake and server startup verified with the real client). The registration was removed afterwards. No model-driven tool call was made (that would spend tokens), so tool discovery/permissions inside a Claude Code session are NOT yet verified by hand. |
| Codex | 0.172.0 | `codex mcp add` produced the TOML above and `codex mcp list` shows the server enabled. Codex has no connection check without running a model, so connecting, discovery and tool calls are NOT verified with the real client. |

Protocol-level coverage (SDK client, in memory and over a real stdio subprocess against a real
API) lives in `apps/mcp/tests`; re-run the manual smoke (list tools, read a file, propose a patch,
approve in the UI, apply) in each client before relying on it.

## Academic research (pliego-research-mcp)

A separate server ([ADR-0011](adr/ADR-0011-academic-research-mcp.md)). It is not bound to a project
and reads no file; it asks the official APIs of IEEE Xplore, Scopus and Springer Nature.

```text
pliego-research-mcp [--allow-propose] [--base-url URL] [--label NAME]
```

### Providers and keys

**Settings → Research** in the web UI: paste the API key of each provider and confirm that you may
use it with an AI assistant. Nothing is asked of a provider without both. Changes apply at once.
The key is stored in a private file on this machine and the browser cannot read it back.

### Before enabling a provider

Signing in through your institution in a browser does **not** authenticate these APIs: each needs
its own key. Read its terms first:

| Provider | Key | What to check |
|---|---|---|
| `ieee` | [developer.ieee.org](https://developer.ieee.org/) | Its terms bar using content as a source for an AI system without IEEE's prior written consent. Ask first. |
| `scopus` | [dev.elsevier.com](https://dev.elsevier.com/) | Works from the institution's network, or with an institutional token that Elsevier issues. Use with AI is allowed only under the conditions of §2.4 of the API Service Agreement. |
| `springer` | [dev.springernature.com](https://dev.springernature.com/) | Terms not reviewed for ADR-0011: the site was unavailable. |

### Registration in Claude Code

```bash
claude mcp add pliego-research -- <venv>/bin/pliego-research-mcp --allow-propose
```

With the dev stack add `--base-url http://127.0.0.1:8000`.

### Tools

| Tool | Effect |
|---|---|
| `list_providers` | which providers are active, and why the others are not |
| `search_works` | search by topic, title, author and years; one record per article |
| `get_work` | the merged record of one article |
| `verify_citation` | `confirmed`, `mismatch`, `not_found` or `unverifiable` |
| `get_bibtex` | BibTeX with the library's conventions |
| `check_library` | which DOIs are already in the library |
| `propose_references` | `--allow-propose`: suggests articles, by id; you decide in Library → Proposals |
| `list_proposals` | `--allow-propose`: what was suggested in this session and what you decided |

Pliego must be running: the server reads the providers from its API.

### Skills

The [global research skills](../integrations/claude-code/README.md) use these tools when they are
connected, and work with local files when they are not.
