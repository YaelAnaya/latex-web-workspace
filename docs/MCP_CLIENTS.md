# MCP client registration · latexws-mcp

`latexws-mcp` is the stdio MCP server of LaTeX Web Workspace (spec: [CLI_MCP.md](CLI_MCP.md) §3).
It is an adapter over the HTTP API: every authorization decision (scopes, project binding,
trust, human approval, dirty editor buffers) is made by the API, never by the MCP server.

- SDK: official MCP Python SDK, pinned `mcp==2.3.0` (`apps/mcp/pyproject.toml`). 2.x renamed
  `FastMCP` to `MCPServer` (`mcp.server.mcpserver`).
- Transport: **stdio only**. `--transport` anything else is a usage error (exit 2). stdout carries
  only JSON-RPC; logs go to stderr (`--log-level`, default `WARNING`).
- Tools (14): `get_project`, `list_files`, `read_file`, `get_diagnostics`, `get_bibliography`,
  `get_build`, `get_build_logs`, `get_pdf_metadata`, `propose_patch`, `get_proposal`,
  `apply_patch`, `start_build`, `cancel_build`, `get_git_status`. There is no exec, direct write,
  fetch, commit, trust or approval tool.
- Resources: templates `latexws://projects/{projectId}/files/{encodedPath}`,
  `latexws://projects/{projectId}/diagnostics`, `latexws://projects/{projectId}/builds/{buildId}`
  plus a paginated `resources/list`. Prompts: `review_latex_errors`, `review_document_patch`.
- Results: `{status, data, error:{code,message,retryable,category}, truncated, untrusted}` as
  structured content and JSON text, `isError` on failure, at most 64 KiB per result. File text,
  logs and diagnostics are flagged in `untrusted.fields` (data, not instructions).

## 1. Create a least-privilege token and profile

```bash
# human step, with an admin profile:
latexws token create --kind mcp --project thesis \
  --scope project:read --scope builds:read \
  --ttl 7d --profile thesis-agent
```

Add `--scope patches:propose --scope patches:apply` to let the agent propose and apply patches
(each patch still needs a human approval), `builds:run` to start builds (the project must also be
trusted by a human) and `git:read` for `get_git_status`. The token is stored in the named profile
(OS keyring or a 0600 file), never in the client configuration.

### Token created in the web UI instead

Settings > Integrations creates the same kind of token and shows it **once**. Store it in a CLI
profile with `latexws profile add`, which reads the token from standard input only (never from
argv, so it does not reach the process list or shell history), validates it against
`GET /api/v1/auth/session`, stores it like `latexws login` does (OS keyring or a 0600 file) and
prints no secret:

```bash
# macOS, token on the clipboard
pbpaste | latexws profile add thesis-agent --token-stdin
# Linux: wl-paste | ...   or   xclip -selection clipboard -o | ...
# Windows PowerShell: Get-Clipboard | latexws profile add thesis-agent --token-stdin

# portable (bash or zsh): paste the token at the hidden prompt
printf 'Token: '; read -rs T; echo; printf '%s' "$T" | latexws profile add thesis-agent --token-stdin; unset T
```

Options: `--base-url URL` (default: the current default profile's URL, else
`http://127.0.0.1:8080`), `--project UUID|NAME` (only for unbound tokens; project-bound tokens
already imply their project), `--default` (make it the default profile) and `--force` (replace an
existing profile of that name). `latexws profile list` shows profiles without secrets and
`latexws profile remove NAME` forgets one locally; the token stays valid on the server until you
revoke it in Settings > Integrations or with `latexws token revoke ID`.

`latexws login --profile NAME` is a different command: it exchanges the installation's bootstrap
secret for a **new admin** token. Do not use it for agents.

`latexws-mcp --profile NAME` loads the profile exactly like `latexws --profile NAME`
(same store under `$XDG_CONFIG_HOME/latexws`, default `~/.config/latexws`). Differences on purpose:

- `LATEXWS_TOKEN` (the CLI override) is **ignored**, so an admin token in the agent host's
  environment can never replace the MCP profile. `LATEXWS_MCP_TOKEN` is the explicit override.
- Only tokens of kind `mcp` are accepted; a human/admin token is refused (`TOKEN_NOT_MCP`).
- `--base-url` overrides the profile URL; `--project` (UUID or alias) sets a default project so
  `project_id` becomes optional in the tools.

Use an absolute path to the executable if the client's `PATH` differs from your shell's
(`which latexws-mcp`, or `<venv>/bin/latexws-mcp`). `latexws mcp serve` is an alias that execs it.
If the client does not run as your user or sets another `HOME`, pass `XDG_CONFIG_HOME` in the
server's `env`.

## 2. Claude Code

```bash
claude mcp add latex-workspace -- latexws-mcp --profile thesis-agent --transport stdio
# "--" separates claude's options from the server command and its arguments
claude mcp add --scope user latex-workspace -e XDG_CONFIG_HOME=/path/to/xdg -- \
  /abs/path/latexws-mcp --profile thesis-agent --transport stdio
claude mcp list          # health check: should print "✔ Connected"
claude mcp get latex-workspace
claude mcp remove latex-workspace
```

Scopes: `local` (default, private to you in the current project), `project` (writes a shared
`.mcp.json`; Claude Code asks for approval before running it) and `user`. Syntax verified with
Claude Code 2.1.323 (`claude mcp add --help`).

## 3. Codex

`codex mcp add latex-workspace -- latexws-mcp --profile thesis-agent --transport stdio`
writes this to `$CODEX_HOME/config.toml` (default `~/.codex/config.toml`), or add it by hand:

```toml
[mcp_servers.latex-workspace]
command = "/abs/path/latexws-mcp"
args = ["--profile", "thesis-agent", "--transport", "stdio"]
# optional, only non-secret values:
# env = { XDG_CONFIG_HOME = "/path/to/xdg" }
```

Generated by Codex CLI 0.172.0 (checked against an isolated `CODEX_HOME`).

## 4. Generic `mcpServers` JSON

For clients that read an `mcpServers` object (adapt to the client and version; this is not
guaranteed to be identical everywhere):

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

Never put the token in `args` or `env`; keep it in the profile.

## 5. Operating notes

- Errors: a failed operation is a normal tool result with `isError: true` and a stable code
  (`SCOPE_MISSING`, `PROJECT_OUT_OF_SCOPE`, `BASE_HASH_STALE`, `DIRTY_DOCUMENT`,
  `PROPOSAL_NOT_APPROVED`, `PROJECT_NOT_TRUSTED`, ...). `error.category` is `api`, `auth`,
  `validation`, `connection`, `timeout` or `internal`; `connection`/`timeout` mean the API could
  not be reached and say nothing about the operation itself.
- Patch flow: `read_file` (note `baseHash`) -> `propose_patch` -> a human approves the exact digest in
  the web UI or with `latexws proposal approve` -> `get_proposal` shows `approved` ->
  `apply_patch` with the approved digest. A dirty editor buffer or draft, a changed file, an
  expired proposal or a revoked token make `apply_patch` fail without writing.
- If the agent host also has shell/file tools, this MCP server does not restrict them; the policy
  covers operations of this application only.
- Debugging: run `latexws-mcp --profile NAME --log-level DEBUG` from a terminal and pipe
  JSON-RPC lines to it; everything diagnostic is on stderr.

## 6. Smoke test results (honest status)

Run on 2026-12-10 against a standalone API instance (tmp workspace, thesis fixture, MCP token
with `project:read builds:read`, profile `thesis-agent`):

| Client | Version | Result |
|---|---|---|
| Claude Code | 2.1.323 | `claude mcp add -s local ...` + `claude mcp list` -> `latex-workspace: ... - ✔ Connected` (initialize handshake and server startup verified with the real client). The registration was removed afterwards. No model-driven tool call was made (that would spend tokens), so tool discovery/permissions inside a Claude Code session are NOT yet verified by hand. |
| Codex | 0.172.0 | `codex mcp add` produced the TOML above and `codex mcp list` shows the server enabled. Codex has no connection check without running a model, so connecting, discovery and tool calls are NOT verified with the real client. |

Protocol-level coverage (SDK client, in memory and over a real stdio subprocess against a real
API) lives in `apps/mcp/tests`; re-run the manual smoke (list tools, read a file, propose a patch,
approve in the UI, apply) in each client before relying on it.
