# ADR-0005 · Local Git security policy (FR-14)

**Status:** accepted · **Date:** 2026-12-10 · **Scope:** `latex_api.domain.git`, `latex_api.infrastructure.git.{runner,cli}`, `latex_api.application.git_service`

A project is attacker-controlled data (a cloned repository, an archive, files written by an
agent). Git is a program that executes other programs named in repository configuration, hooks
and attributes. This ADR records how the backend runs Git without ever running anything that
comes from the project. It describes the code as implemented; nothing here is aspirational.

## Decision

Defense in depth, five independent layers. Any one of them already stops the known attack
paths; the tests below exercise them separately.

### 1. Who may run Git at all (`git_service`)

- Reads (`status`, `diff`, `log`) and writes (`init`, stage, unstage, `commit`) are "local" and
  "human (not mcp)" operations respectively: a request that declares `X-Latexws-Client: mcp` is
  refused with 403 `HUMAN_REQUIRED`, and the MCP adapter has no Git write tool (only
  `get_git_status` behind `--allow-git-read`). *(Superseded wording: this originally required the
  `git:read`/`git:write` scopes and a human principal; scopes were removed by ADR-0006, and the
  caller's client kind is self-declared, so this is a guard rail, not a boundary.)*
- The project must be **trusted** by a human (explicit action in the UI or CLI). For an untrusted project the API answers
  409 `PROJECT_NOT_TRUSTED` and no Git process is started.
- Writes run under the per-project mutation lock. `commit` re-reads the status and compares the
  **stage token** (sha256 of HEAD plus the staged entries and unmerged paths) with the one the
  user reviewed, otherwise 409 `GIT_STATUS_CHANGED`. Detached HEAD, conflicts and an operation in
  progress (rebase, merge, cherry-pick, revert, bisect) block writes.
- The commit identity comes from the request or the app setting `git.identity`, never from the
  host or the repository (`GIT_IDENTITY_REQUIRED` otherwise).
- No remote operation exists: there is no `fetch`, `pull`, `push`, `clone`, `checkout`, `reset`,
  `merge`, `rebase`, `stash` or submodule handling, and no `--amend`.

### 2. Repository layout (`RepoLayout`, no Git process)

`<project>/.git` must be a real directory: a gitfile, a symlink, a linked worktree
(`commondir`), a submodule checkout or a non-regular `.git/config` is refused with 409
`GIT_UNSUPPORTED_LAYOUT`. `git init` is refused (409 `GIT_PARENT_REPOSITORY`) when any ancestor of the project contains
`.git` (filesystem walk plus `rev-parse --show-toplevel`), so repositories are never nested; the project
root is resolved without following symlinks (`SafeRoot`).

### 3. Repository configuration deny-list (`domain.git.unsafe_config_keys`)

`.git/config` is read with `git config --file=... --no-includes --null --list` and **every**
operation is refused with 409 `GIT_CONFIG_UNSAFE` (problem member `unsafeKeys`) if it defines
anything Git could execute, instead of trying to out-guess Git's config precedence:

- whole sections: `include`, `includeIf`, `filter`, `credential`, `gpg`, `hook`, `uploadpack`,
  `receivepack`, `pager`, `difftool`, `mergetool`, `sendemail`, `instaweb`, `browser`, `man`, `web`;
- exact keys such as `core.hooksPath`, `core.sshCommand`, `core.gitProxy`, `core.askPass`,
  `core.editor`, `core.pager`, `core.worktree`, `core.alternateRefsCommand`,
  `core.virtualFileSystem`, `sequence.editor`, `diff.external`, `interactive.diffFilter`,
  `extensions.partialClone`, `extensions.worktreeConfig`;
- `core.fsmonitor` and `core.bare` unless false, `submodule.*.update` starting with `!`;
- any other key whose last component names a program (`cmd`, `command`, `program`, `driver`,
  `helper`, `textconv`, `process`, `clean`, `smudge`, `sshcommand`, `askpass`, `hookspath`,
  `fsmonitor`, `editor`, `pager`, ...), including on `remote.*` (remotes are never contacted,
  only program-valued keys matter there). `alias.*` is ignored because only built-in
  subcommands are ever invoked. An unparseable config is treated as unsafe.

### 4. Argv allowlist (`runner.check_argv`)

`asyncio.create_subprocess_exec` with a fixed argv, never a shell. Only these subcommands exist:
`version status diff log init add restore rm commit config rev-parse`. Every token before `--`
must be in the exact per-subcommand allowlist (`ALLOWED_OPTIONS`) or an allowlisted `--opt=`
prefix whose value the adapter computes itself (`--max-count=`, `--format=`, `--template=`,
`--initial-branch=`, `--file=`). Client data (relative pathspecs) only appears after `--`, made
literal by `--literal-pathspecs` and `GIT_LITERAL_PATHSPECS=1`, or on stdin (commit message via
`--file=-`). Forbidden by construction: `-c`, `--ext-diff`, `--textconv`, `--amend`, `-a`,
`--chmod`, `--separate-git-dir`, `--global`, `--show-signature`. Commits always use
`--no-verify --no-gpg-sign --no-edit`. A violation is a programming error (`GitArgvRejected`),
not a user error.

### 5. Process environment and `-c` overrides

- **Environment built from scratch** (nothing inherited, so `GIT_CONFIG_PARAMETERS`,
  `SSH_AUTH_SOCK`, secrets in the API's environment never reach Git): `PATH` is an **empty
  private directory**, `HOME`/`XDG_CONFIG_HOME` are private and empty, `GIT_CONFIG_NOSYSTEM=1`,
  `GIT_CONFIG_SYSTEM`/`GIT_CONFIG_GLOBAL` = `/dev/null`, `GIT_ATTR_NOSYSTEM`, no terminal prompt,
  askpass, ssh command, pager or editor, `GIT_ALLOW_PROTOCOL=""`, `GIT_NO_REPLACE_OBJECTS`,
  `GIT_NO_LAZY_FETCH`, `GIT_OPTIONAL_LOCKS=0`, `LC_ALL=C`, `TZ=UTC`.
- **Pinned repository**: `cwd` = project root, `GIT_DIR=<root>/.git`, `GIT_WORK_TREE=<root>`,
  `GIT_CEILING_DIRECTORIES=<parent>`: no discovery of parent repositories.
- **Per-invocation `-c` overrides** (command-line scope beats repository config and is inherited
  by child Git processes): `core.hooksPath` = empty read-only directory, `core.fsmonitor=false`,
  `core.untrackedCache=false`, pager/editor/ssh/askpass/gpg programs = `false`/empty,
  `diff.external=`, `credential.helper=`, `protocol.allow=never`, `submodule.recurse=false`,
  `commit.gpgSign=false`, `gc.auto=0`, `maintenance.auto=false`, `init.templateDir` = empty
  directory, `hook.<event>.enabled=false` for ten events (config-based hooks do not live in
  `hooksPath`), `safe.directory=<root>` (honored only from this protected scope).
  `git init` additionally passes `--template=<empty dir>` so no sample hooks are copied.
- **Resource limits**: 20 s timeout, stdout capped (8 MiB; diff 512 KiB; status 5000 entries),
  stderr 64 KiB, 4 concurrent processes, own process group killed with SIGKILL on timeout,
  overflow or cancellation. Runtime directories are created `0700`, owned by the API user,
  not symlinks, and the hooks/templates/empty-bin directories must stay empty (`0500`).
- Errors returned to clients are reduced to one sanitized line with project and runtime paths
  replaced by `<path>`.

## Evidence

All in `apps/api/tests`, against a real `git` binary:

- `test_git_policy.py`: argv allowlist (rejects `push`, `fetch`, `reset`, `-c`, `--ext-diff`,
  `--amend`, `--chmod`, `--separate-git-dir`, `--global`, options before the subcommand, paths
  before `--`); the environment is built from scratch even with `GIT_CONFIG_PARAMETERS` and
  `SSH_AUTH_SOCK` set; runtime directories must stay empty; deny-list unit cases and a case that an
  ordinary config is accepted.
- `test_git_cli.py`: `test_positive_control_hostile_repo_executes_with_plain_git` proves the
  hostile fixture (fsmonitor, `core.hooksPath`, config-based hooks, external diff, textconv,
  gpg) really executes under plain Git, so the negative results mean something;
  `test_unsafe_repo_config_is_denied` (parametrized) and `test_unparseable_config_is_denied` cover
  the deny-list; `test_overrides_neutralize_even_without_policy_check` runs the same hostile
  repository with the deny-list bypassed and nothing fires; `test_classic_hooks_in_git_dir_do_not_run`;
  `test_gitfile_and_symlinked_git_dir_are_unsupported`; `test_init_and_enclosing_repository_detection`;
  `test_pathspec_magic_is_literal`; `test_identity_never_comes_from_repo_or_host`;
  `test_runner_timeout_kills_process_group`, `test_runner_caps_output`,
  `test_runner_passes_fixed_argv_and_private_env`.
- `test_api_git.py` (HTTP): untrusted project never starts Git, an `mcp` client is refused writes (`HUMAN_REQUIRED`), status-token
  mismatch is 409, init refused inside a parent repository, unsafe config is 409,
  `test_hooks_do_not_run_on_commit_over_http`, `test_pathspec_magic_is_literal_over_http`,
  detached HEAD blocks commit, commit blocked while a proposal is pending for a staged file.

## Consequences and limitations

- **Development workspace under this repository's `.git`.** The default dev workspace
  (`.data/workspace`) lies inside the repository's own work tree, so Git initialization is refused
  there (409 `GIT_PARENT_REPOSITORY`). This is by design. Use
  `python3 scripts/dev.py --workspace PATH` (or `LATEXWS_WORKSPACE_DIR`) with a directory outside
  any Git repository; the launcher prints a warning when the workspace is inside one. The Docker
  installation is not affected.
- Existing repositories that use a legitimately configured credential helper, hooks path,
  includes or LFS filters are refused (`GIT_CONFIG_UNSAFE`) rather than partially supported.
  Worktrees, submodules and gitfiles are unsupported.
- The deny-list is a lower bound on what is dangerous; the `-c` overrides, empty `PATH`, empty
  hooks/template directories and the pinned environment are what actually keep execution out if a
  future Git version adds a new executable key. Re-run the hostile-repository tests when raising
  the Git version of the API image.
- No network operations: remotes are read as configuration only and never contacted.
