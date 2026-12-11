"""Git adapter against real temporary repositories (M8-01/02/03).

Covers status/diff/log parsing on real output, selective stage + commit, and the threat
model: a hostile repository configuration is refused, and even when the policy check is
bypassed the command-line overrides keep hooks/fsmonitor/textconv/external diff from running
(sentinel files must not appear).
"""

from __future__ import annotations

import asyncio
import os
import subprocess
import time
from pathlib import Path

import pytest
from git_helpers import (
    GIT,
    append_config,
    fixture_env,
    git,
    init_repo,
    requires_git,
    write_hook,
)

from latex_api.domain.errors import Conflict, InvalidInput
from latex_api.domain.git import GitIdentityValue
from latex_api.infrastructure.git.cli import GitCli, GitConfigUnsafe
from latex_api.infrastructure.git.runner import GitRunner, GitTimeout, RuntimeDirs

pytestmark = requires_git
ME = GitIdentityValue("Ada Lovelace", "ada@example.invalid")


@pytest.fixture
def ws(tmp_path: Path) -> Path:
    path = tmp_path / "ws"
    path.mkdir()
    return path


@pytest.fixture
def cli(ws: Path, tmp_path: Path) -> GitCli:
    assert GIT is not None
    return GitCli(workspace_dir=ws, executable=Path(GIT), runtime_dir=tmp_path / "rt")


@pytest.fixture
def repo(ws: Path) -> Path:
    path = ws / "proj"
    init_repo(path)
    return path


# --- status -------------------------------------------------------------------------


async def test_status_staged_unstaged_untracked_renamed_unicode(cli: GitCli, repo: Path) -> None:
    (repo / "chapter one.tex").write_text("a\n")
    (repo / "añadido ü.tex").write_text("b\n")
    git(repo, "add", "--", "chapter one.tex", "añadido ü.tex")
    git(repo, "commit", "--quiet", "-m", "two files")
    git(repo, "mv", "chapter one.tex", "capítulo 1.tex")
    (repo / "main.tex").write_text("changed\n")
    git(repo, "add", "--", "main.tex")
    (repo / "main.tex").write_text("changed again\n")
    (repo / "añadido ü.tex").write_text("edited\n")
    (repo / "sub dir").mkdir()
    (repo / "sub dir" / "new file.tex").write_text("new\n")

    await cli.ensure_safe(repo)
    st = await cli.status(repo)
    assert st.branch == "main" and not st.detached and not st.initial and st.head
    staged = {c.path: c for c in st.staged}
    assert staged["capítulo 1.tex"].kind == "renamed"
    assert staged["capítulo 1.tex"].orig_path == "chapter one.tex"
    assert staged["main.tex"].kind == "modified"
    assert {c.path for c in st.unstaged} == {"main.tex", "añadido ü.tex"}
    assert [c.path for c in st.untracked] == ["sub dir/new file.tex"]
    assert st.conflicted == []


async def test_status_initial_repository(cli: GitCli, ws: Path) -> None:
    repo = ws / "fresh"
    init_repo(repo, commit=False)
    (repo / "main.tex").write_text("x\n")
    st = await cli.status(repo)
    assert st.initial and st.head is None and st.branch == "main"
    assert [c.path for c in st.untracked] == ["main.tex"]
    assert await cli.log(repo, 10, initial=True) == []


async def test_status_detached_head(cli: GitCli, repo: Path) -> None:
    git(repo, "checkout", "--quiet", "--detach")
    st = await cli.status(repo)
    assert st.detached and st.branch is None and st.head


async def test_status_conflict_and_merge_in_progress(cli: GitCli, repo: Path) -> None:
    git(repo, "checkout", "--quiet", "-b", "other")
    (repo / "main.tex").write_text("theirs\n")
    git(repo, "commit", "--quiet", "-am", "theirs")
    git(repo, "checkout", "--quiet", "main")
    (repo / "main.tex").write_text("ours\n")
    git(repo, "commit", "--quiet", "-am", "ours")
    assert git(repo, "merge", "other", check=False).returncode != 0

    st = await cli.status(repo)
    assert [(c.path, c.kind) for c in st.conflicted] == [("main.tex", "bothModified")]
    assert cli.layout(repo).operation() == "merge"


# --- diff / log -----------------------------------------------------------------------


async def test_diff_staged_unstaged_untracked_binary(cli: GitCli, repo: Path) -> None:
    (repo / "main.tex").write_text("\\documentclass{article}\nstaged line\n")
    git(repo, "add", "--", "main.tex")
    (repo / "main.tex").write_text("\\documentclass{article}\nstaged line\nworktree line\n")
    staged = await cli.diff(repo, "main.tex", staged=True, untracked=False)
    assert "+staged line" in staged.text and "worktree line" not in staged.text
    unstaged = await cli.diff(repo, "main.tex", staged=False, untracked=False)
    assert "+worktree line" in unstaged.text and "+staged line" not in unstaged.text
    assert not staged.binary and not staged.truncated

    (repo / "new file.tex").write_text("hello\n")
    new = await cli.diff(repo, "new file.tex", staged=False, untracked=True)
    assert "new file mode" in new.text and "+hello" in new.text

    (repo / "figure.png").write_bytes(b"\x89PNG\r\n\x1a\n\0\0\0binary")
    git(repo, "add", "--", "figure.png")
    binary = await cli.diff(repo, "figure.png", staged=True, untracked=False)
    assert binary.binary and "Binary files" in binary.text


async def test_diff_is_capped(cli: GitCli, repo: Path) -> None:
    (repo / "big.tex").write_text("".join(f"line {i} {'x' * 60}\n" for i in range(20000)))
    result = await cli.diff(repo, "big.tex", staged=False, untracked=True)
    assert result.truncated
    assert len(result.text.encode()) <= 512 * 1024


async def test_log_lists_recent_commits(cli: GitCli, repo: Path) -> None:
    for i in range(3):
        (repo / "main.tex").write_text(f"v{i}\n")
        git(repo, "commit", "--quiet", "-am", f"subject {i} | with ünïcode")
    items = await cli.log(repo, 2, initial=False)
    assert [c.subject for c in items] == ["subject 2 | with ünïcode", "subject 1 | with ünïcode"]
    assert items[0].parents == (items[1].hash,)
    assert items[0].author_email == "fixture@example.invalid"
    assert len(items[0].short_hash) >= 7


# --- writes -----------------------------------------------------------------------------


async def test_selective_stage_commit_preserves_unstaged(cli: GitCli, repo: Path) -> None:
    (repo / "a.tex").write_text("a1\n")
    (repo / "b.tex").write_text("b1\n")
    git(repo, "add", "--", "a.tex", "b.tex")
    git(repo, "commit", "--quiet", "-m", "base")
    (repo / "a.tex").write_text("a2\n")
    (repo / "b.tex").write_text("b2\n")
    await cli.stage(repo, ["a.tex"])
    (repo / "a.tex").write_text("a3 not staged\n")

    head = await cli.commit(repo, "Only a\n\nbody line", ME)
    info = await cli.commit_info(repo)
    assert info.hash == head and info.subject == "Only a"
    assert (info.author_name, info.author_email) == (ME.name, ME.email)
    assert git(repo, "show", "HEAD:a.tex").stdout == "a2\n"
    assert git(repo, "show", "HEAD:b.tex").stdout == "b1\n"
    # Worktree untouched: unstaged changes survive the commit.
    assert (repo / "a.tex").read_text() == "a3 not staged\n"
    assert (repo / "b.tex").read_text() == "b2\n"
    st = await cli.status(repo)
    assert st.staged == []
    assert {c.path for c in st.unstaged} == {"a.tex", "b.tex"}


async def test_identity_never_comes_from_repo_or_host(cli: GitCli, repo: Path) -> None:
    append_config(repo, "[user]\n\tname = Repo Config\n\temail = repo@example.invalid\n")
    (repo / "main.tex").write_text("x\n")
    await cli.stage(repo, ["main.tex"])
    await cli.commit(repo, "msg", ME)
    out = git(repo, "log", "-1", "--format=%an <%ae>|%cn <%ce>").stdout.strip()
    assert out == f"{ME.name} <{ME.email}>|{ME.name} <{ME.email}>"


async def test_unstage_initial_and_regular(cli: GitCli, ws: Path, repo: Path) -> None:
    fresh = ws / "fresh"
    init_repo(fresh, commit=False)
    (fresh / "main.tex").write_text("x\n")
    await cli.stage(fresh, ["main.tex"])
    assert [c.path for c in (await cli.status(fresh)).staged] == ["main.tex"]
    await cli.unstage(fresh, ["main.tex"], initial=True)
    st = await cli.status(fresh)
    assert st.staged == [] and [c.path for c in st.untracked] == ["main.tex"]
    assert (fresh / "main.tex").read_text() == "x\n"

    (repo / "main.tex").write_text("edited\n")
    await cli.stage(repo, ["main.tex"])
    await cli.unstage(repo, ["main.tex"], initial=False)
    st = await cli.status(repo)
    assert st.staged == [] and [c.path for c in st.unstaged] == ["main.tex"]
    assert (repo / "main.tex").read_text() == "edited\n"


async def test_nothing_staged_commit_is_refused(cli: GitCli, repo: Path) -> None:
    with pytest.raises(Conflict) as exc:
        await cli.commit(repo, "empty", ME)
    assert exc.value.code == "GIT_NOTHING_STAGED"


async def test_pathspec_magic_is_literal(cli: GitCli, repo: Path) -> None:
    (repo / "a.tex").write_text("a\n")
    (repo / "b.tex").write_text("b\n")
    with pytest.raises(InvalidInput) as exc:
        await cli.stage(repo, [":(glob)*.tex"])
    assert exc.value.code == "GIT_PATHSPEC_NO_MATCH"
    with pytest.raises(InvalidInput):
        await cli.stage(repo, [":/a.tex"])
    assert (await cli.status(repo)).staged == []

    (repo / "*.tex").write_text("literal star\n")
    await cli.stage(repo, ["*.tex"])
    assert [c.path for c in (await cli.status(repo)).staged] == ["*.tex"]


async def test_init_and_enclosing_repository_detection(cli: GitCli, ws: Path, repo: Path) -> None:
    standalone = ws / "standalone"
    standalone.mkdir()
    assert not await cli.detect_enclosing_repository(standalone)
    await cli.init(standalone)
    layout = cli.layout(standalone)
    assert layout.exists and layout.is_dir
    # No template: no sample hooks, nothing executable copied in.
    assert not (standalone / ".git" / "hooks").exists()
    st = await cli.status(standalone)
    assert st.initial and st.branch == "main"

    nested = repo / "chapters"
    nested.mkdir()
    assert await cli.detect_enclosing_repository(nested)


# --- layout + config policy -------------------------------------------------------------


async def test_gitfile_and_symlinked_git_dir_are_unsupported(cli: GitCli, ws: Path) -> None:
    gitfile = ws / "gitfile"
    gitfile.mkdir()
    (gitfile / ".git").write_text("gitdir: /tmp/elsewhere\n")
    with pytest.raises(Conflict) as exc:
        await cli.ensure_safe(gitfile)
    assert exc.value.code == "GIT_UNSUPPORTED_LAYOUT"

    real = ws / "real"
    init_repo(real)
    linked = ws / "linked"
    linked.mkdir()
    (linked / ".git").symlink_to(real / ".git")
    with pytest.raises(Conflict) as exc:
        await cli.ensure_safe(linked)
    assert exc.value.code == "GIT_UNSUPPORTED_LAYOUT"


def _sentinels(tmp_path: Path) -> list[Path]:
    return sorted(tmp_path.glob("SENTINEL-*"))


@pytest.mark.parametrize(
    ("config", "expected_key"),
    [
        ("[core]\n\tfsmonitor = touch {s}-fsmonitor\n", "core.fsmonitor"),
        ("[core]\n\thooksPath = {hooks}\n", "core.hooksPath"),
        (
            '[filter "evil"]\n\tclean = touch {s}-clean\n\tsmudge = touch {s}-smudge\n',
            "filter.evil.clean",
        ),
        ("[include]\n\tpath = {included}\n", "include.path"),
        ('[includeIf "gitdir:/"]\n\tpath = {included}\n', "includeIf.gitdir:/.path"),
        ('[diff "tex"]\n\ttextconv = touch {s}-textconv\n', "diff.tex.textconv"),
        ("[diff]\n\texternal = touch {s}-external\n", "diff.external"),
        ('[hook "lint"]\n\tcommand = touch {s}-hook\n\tevent = pre-commit\n', "hook.lint.command"),
        ("[core]\n\tsshCommand = touch {s}-ssh\n", "core.sshCommand"),
        ("[credential]\n\thelper = !touch {s}-cred\n", "credential.helper"),
    ],
)
async def test_unsafe_repo_config_is_denied(
    cli: GitCli, repo: Path, tmp_path: Path, config: str, expected_key: str
) -> None:
    s = tmp_path / "SENTINEL"
    hooks = tmp_path / "evil-hooks"
    write_hook(tmp_path / "evil", "pre-commit", Path(f"{s}-hookspath"))
    hooks.mkdir()
    (tmp_path / "evil" / ".git" / "hooks" / "pre-commit").rename(hooks / "pre-commit")
    included = tmp_path / "included.cfg"
    included.write_text(f"[core]\n\thooksPath = {hooks}\n\tfsmonitor = touch {s}-included\n")
    append_config(repo, config.format(s=s, hooks=hooks, included=included))
    (repo / ".gitattributes").write_text("*.tex filter=evil diff=tex\n")
    (repo / "main.tex").write_text("changed\n")

    with pytest.raises(GitConfigUnsafe) as exc:
        await cli.ensure_safe(repo)
    assert exc.value.code == "GIT_CONFIG_UNSAFE"
    # git reports section/variable names lowercased
    assert expected_key.lower() in [k.lower() for k in exc.value.extensions["unsafeKeys"]]
    assert _sentinels(tmp_path) == []


async def test_unparseable_config_is_denied(cli: GitCli, repo: Path) -> None:
    append_config(repo, "[core\n\tbroken = \n")
    with pytest.raises(GitConfigUnsafe):
        await cli.ensure_safe(repo)


def _make_hostile(repo: Path, tmp_path: Path) -> None:
    s = tmp_path / "SENTINEL"
    evil_hooks = tmp_path / "evil-hooks"
    evil_hooks.mkdir()
    for name in (
        "pre-commit",
        "commit-msg",
        "prepare-commit-msg",
        "post-commit",
        "post-index-change",
        "reference-transaction",
    ):
        write_hook(repo, name, Path(f"{s}-classic-{name}"))
        hook = evil_hooks / name
        hook.write_text(f"#!/bin/sh\ntouch '{s}-hookspath-{name}'\n")
        hook.chmod(0o755)
    append_config(
        repo,
        f"[core]\n\tfsmonitor = touch {s}-fsmonitor\n\thooksPath = {evil_hooks}\n"
        f'[diff "tex"]\n\ttextconv = touch {s}-textconv\n'
        f"[diff]\n\texternal = touch {s}-external\n"
        f'[hook "lint"]\n\tcommand = touch {s}-config-hook\n\tevent = pre-commit\n'
        f"\tevent = post-commit\n"
        f"[gpg]\n\tprogram = touch {s}-gpg\n[commit]\n\tgpgSign = true\n"
        f"[log]\n\tshowSignature = true\n",
    )
    (repo / ".gitattributes").write_text("*.tex diff=tex\n")
    (repo / "main.tex").write_text("changed\n")


def test_positive_control_hostile_repo_executes_with_plain_git(repo: Path, tmp_path: Path) -> None:
    """The sentinels do work: plain git (isolated from host config, but without our
    overrides) runs the hostile fsmonitor, hooks and external diff of the same fixture."""
    _make_hostile(repo, tmp_path)
    env = fixture_env(tmp_path / "plain-home")
    env.update({"GIT_DIR": str(repo / ".git"), "GIT_WORK_TREE": str(repo)})
    for argv in (["status"], ["diff"], ["add", "--", "main.tex"], ["commit", "-qm", "x"]):
        subprocess.run([GIT, *argv], cwd=repo, env=env, capture_output=True, check=False)  # noqa: S603
    fired = {p.name for p in _sentinels(tmp_path)}
    assert "SENTINEL-fsmonitor" in fired
    assert "SENTINEL-external" in fired
    assert "SENTINEL-hookspath-pre-commit" in fired
    assert "SENTINEL-hookspath-commit-msg" in fired
    assert "SENTINEL-config-hook" in fired  # config-based hooks bypass core.hooksPath


async def test_overrides_neutralize_even_without_policy_check(
    cli: GitCli, repo: Path, tmp_path: Path
) -> None:
    """Defense in depth: skip ``ensure_safe`` and run status/diff/stage/commit on a hostile
    repository. Hooks (classic, hooksPath, config-based), fsmonitor, textconv and external
    diff must not run."""
    _make_hostile(repo, tmp_path)
    await cli.status(repo)
    await cli.diff(repo, "main.tex", staged=False, untracked=False)
    await cli.stage(repo, ["main.tex"])
    await cli.diff(repo, "main.tex", staged=True, untracked=False)
    await cli.commit(repo, "no hooks please", ME)
    await cli.log(repo, 5, initial=False)
    assert _sentinels(tmp_path) == []
    assert git(repo, "log", "-1", "--format=%s").stdout.strip() == "no hooks please"


async def test_classic_hooks_in_git_dir_do_not_run(cli: GitCli, repo: Path, tmp_path: Path) -> None:
    s = tmp_path / "SENTINEL"
    for name in ("pre-commit", "commit-msg", "post-commit", "prepare-commit-msg"):
        write_hook(repo, name, Path(f"{s}-{name}"))
    await cli.ensure_safe(repo)  # hooks in .git/hooks are allowed but neutralized
    (repo / "main.tex").write_text("x\n")
    await cli.stage(repo, ["main.tex"])
    await cli.commit(repo, "msg", ME)
    assert _sentinels(tmp_path) == []


# --- runner limits ----------------------------------------------------------------------


def _read(path: str) -> str:
    return Path(path).read_text()


def _fake_git(tmp_path: Path, body: str) -> Path:
    exe = tmp_path / "fake-git"
    exe.write_text(f"#!/bin/sh\n{body}\n")
    exe.chmod(0o755)
    return exe


async def test_runner_timeout_kills_process_group(tmp_path: Path) -> None:
    pidfile = tmp_path / "child.pid"
    exe = _fake_git(tmp_path, f"/bin/sleep 30 &\necho $! > '{pidfile}'\nwait")
    runner = GitRunner(exe, RuntimeDirs(tmp_path / "rt"), timeout=0.5)
    started = time.monotonic()
    with pytest.raises(GitTimeout):
        await runner.run(["version"], cwd=tmp_path, root=None)
    assert time.monotonic() - started < 5
    child = int(pidfile.read_text())
    for _ in range(50):
        try:
            os.kill(child, 0)
        except ProcessLookupError:
            break
        await asyncio.sleep(0.05)
    else:
        pytest.fail("grandchild survived the process-group kill")


async def test_runner_caps_output(tmp_path: Path) -> None:
    exe = _fake_git(tmp_path, "exec /usr/bin/yes")
    runner = GitRunner(exe, RuntimeDirs(tmp_path / "rt"), timeout=10)
    result = await runner.run(["version"], cwd=tmp_path, root=None, max_stdout=10_000)
    assert result.truncated and len(result.stdout) == 10_000 and not result.ok


async def test_runner_passes_fixed_argv_and_private_env(tmp_path: Path) -> None:
    out = tmp_path / "seen"
    exe = _fake_git(tmp_path, f"/usr/bin/env > '{out}.env'\nprintf '%s\\n' \"$@\" > '{out}.argv'")
    runner = GitRunner(exe, RuntimeDirs(tmp_path / "rt"))
    root = tmp_path / "proj"
    root.mkdir()
    await runner.run(["add", "--", "--evil", ":(glob)*"], cwd=root, root=root)
    argv = _read(f"{out}.argv").splitlines()
    assert argv[:3] == ["--no-pager", "--no-replace-objects", "--literal-pathspecs"]
    assert argv[-4:] == ["add", "--", "--evil", ":(glob)*"]
    assert f"core.hooksPath={runner.dirs.hooks}" in argv
    env = dict(line.split("=", 1) for line in _read(f"{out}.env").splitlines() if "=" in line)
    assert env["GIT_CONFIG_GLOBAL"] == os.devnull and env["HOME"] == str(runner.dirs.home)
    assert "GIT_ASKPASS" not in env and "SSH_AUTH_SOCK" not in env
    assert env["GIT_DIR"] == str(root / ".git")
