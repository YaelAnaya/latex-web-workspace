"""Git HTTP API (FR-14): access policy, trust, MCP read-only, stage token, flows, events."""

from __future__ import annotations

import time
from collections.abc import Callable
from pathlib import Path

import pytest
from api_helpers import assert_problem, bearer
from fastapi.testclient import TestClient
from git_helpers import append_config, git, init_repo, requires_git

pytestmark = requires_git
ME = {"name": "Ada Lovelace", "email": "ada@example.invalid"}


def _url(project: dict, tail: str) -> str:
    return f"/api/v1/projects/{project['id']}/git/{tail}"


@pytest.fixture
def trusted(client: TestClient, admin_token: str, project: dict) -> dict:
    r = client.put(
        f"/api/v1/projects/{project['id']}/trust",
        json={"trusted": True},
        headers=bearer(admin_token),
    )
    assert r.status_code == 200, r.text
    return project


@pytest.fixture
def root(workspace: Path, project: dict) -> Path:
    return workspace / project["rootRelativePath"]


@pytest.fixture
def h(admin_token: str) -> dict[str, str]:
    return bearer(admin_token)  # human CLI principal with every scope


def _status(client: TestClient, project: dict, h: dict[str, str]) -> dict:
    r = client.get(_url(project, "status"), headers=h)
    assert r.status_code == 200, r.text
    return r.json()


def _events(client: TestClient) -> list:
    seen: list = []
    client.app.state.container.bus.add_listener(seen.append)  # type: ignore[attr-defined]
    return seen


# --- access policy ------------------------------------------------------------------


def test_untrusted_project_is_refused_and_git_never_runs(
    client: TestClient, project: dict, root: Path, h: dict[str, str]
) -> None:
    for method, tail, body in (
        ("GET", "status", None),
        ("GET", "log", None),
        ("POST", "init", None),
        ("POST", "stage", {"paths": ["main.tex"]}),
    ):
        r = client.request(method, _url(project, tail), headers=h, json=body)
        assert_problem(r, 409, "PROJECT_NOT_TRUSTED")
    assert not (root / ".git").exists()


def test_scopes_and_mcp_is_read_only(
    client: TestClient, trusted: dict, h: dict[str, str], make_token: Callable[..., str]
) -> None:
    assert client.post(_url(trusted, "init"), headers=h).status_code == 200
    reader = bearer(make_token(scopes=["project:read"]))
    assert_problem(client.get(_url(trusted, "status"), headers=reader), 403, "SCOPE_MISSING")
    cli_read = bearer(make_token(scopes=["git:read"]))
    assert client.get(_url(trusted, "status"), headers=cli_read).status_code == 200
    assert_problem(
        client.post(_url(trusted, "stage"), headers=cli_read, json={"paths": ["main.tex"]}),
        403,
        "SCOPE_MISSING",
    )

    mcp = bearer(make_token(kind="mcp", scopes=["git:read", "git:write"], project_id=trusted["id"]))
    status = client.get(_url(trusted, "status"), headers=mcp)
    assert status.status_code == 200
    token = status.json()["statusToken"]
    for tail, body in (
        ("init", None),
        ("stage", {"paths": ["main.tex"]}),
        ("unstage", {"paths": ["main.tex"]}),
        ("commit", {"message": "x", "expectedStatusToken": token, "identity": ME}),
    ):
        r = client.post(_url(trusted, tail), headers=mcp, json=body)
        assert_problem(r, 403, "HUMAN_REQUIRED")
    assert _status(client, trusted, h)["staged"] == []
    assert_problem(
        client.put("/api/v1/git/identity", headers=mcp, json={"identity": ME}),
        403,
        "HUMAN_REQUIRED",
    )


def test_unauthenticated(client: TestClient, trusted: dict) -> None:
    assert_problem(client.get(_url(trusted, "status")), 401)


# --- flows --------------------------------------------------------------------------


def test_init_stage_commit_flow_with_identity(
    client: TestClient, trusted: dict, root: Path, h: dict[str, str]
) -> None:
    seen = _events(client)
    st = _status(client, trusted, h)
    assert st["repository"] is False and st["parentRepository"] is False

    r = client.post(_url(trusted, "init"), headers=h)
    assert r.status_code == 200, r.text
    st = r.json()
    assert st["repository"] and st["initial"] and st["branch"] == "main"
    assert [c["path"] for c in st["untracked"]] == ["main.tex"]
    assert not (root / ".git" / "hooks").exists()
    assert_problem(client.post(_url(trusted, "init"), headers=h), 409, "GIT_REPOSITORY_EXISTS")

    r = client.post(_url(trusted, "stage"), headers=h, json={"paths": ["main.tex"]})
    assert r.status_code == 200, r.text
    st = r.json()
    assert [(c["path"], c["kind"]) for c in st["staged"]] == [("main.tex", "added")]
    assert st["canCommit"] and st["identity"] is None

    body = {"message": "First draft", "expectedStatusToken": st["statusToken"]}
    assert_problem(
        client.post(_url(trusted, "commit"), headers=h, json=body), 409, "GIT_IDENTITY_REQUIRED"
    )

    body |= {"identity": ME, "rememberIdentity": True}
    r = client.post(_url(trusted, "commit"), headers=h, json=body)
    assert r.status_code == 200, r.text
    result = r.json()
    assert result["commit"]["subject"] == "First draft"
    assert result["commit"]["authorEmail"] == ME["email"]
    assert result["status"]["staged"] == [] and result["status"]["initial"] is False
    assert result["status"]["head"] == result["commit"]["hash"]
    assert result["status"]["identity"] == ME
    assert client.get("/api/v1/git/identity", headers=h).json() == {"identity": ME}

    log = client.get(_url(trusted, "log"), headers=h, params={"limit": 5}).json()
    assert [c["subject"] for c in log["items"]] == ["First draft"]

    reasons = [e.data["reason"] for e in seen if e.type == "git.changed"]
    assert reasons[:3] == ["init", "stage", "commit"]


def test_selective_commit_preserves_unstaged(
    client: TestClient, trusted: dict, root: Path, h: dict[str, str]
) -> None:
    init_repo(root)
    (root / "a.tex").write_text("a\n")
    (root / "b.tex").write_text("b\n")
    (root / "main.tex").write_text("edited main\n")
    client.put("/api/v1/git/identity", headers=h, json={"identity": ME})
    st = client.post(_url(trusted, "stage"), headers=h, json={"paths": ["a.tex"]}).json()
    assert [c["path"] for c in st["staged"]] == ["a.tex"]
    r = client.post(
        _url(trusted, "commit"),
        headers=h,
        json={"message": "Add a", "expectedStatusToken": st["statusToken"]},
    )
    assert r.status_code == 200, r.text
    st = r.json()["status"]
    assert [c["path"] for c in st["unstaged"]] == ["main.tex"]
    assert [c["path"] for c in st["untracked"]] == ["b.tex"]
    assert (root / "main.tex").read_text() == "edited main\n"
    assert git(root, "show", "--name-only", "--format=", "HEAD").stdout.split() == ["a.tex"]

    st = client.post(_url(trusted, "unstage"), headers=h, json={"paths": ["a.tex"]}).json()
    assert st["staged"] == []


def test_status_token_mismatch_is_409(
    client: TestClient, trusted: dict, root: Path, h: dict[str, str]
) -> None:
    init_repo(root)
    (root / "a.tex").write_text("a\n")
    (root / "b.tex").write_text("b\n")
    reviewed = client.post(_url(trusted, "stage"), headers=h, json={"paths": ["a.tex"]}).json()
    # The stage changes behind the reviewer's back (another tab / the CLI).
    client.post(_url(trusted, "stage"), headers=h, json={"paths": ["b.tex"]})
    r = client.post(
        _url(trusted, "commit"),
        headers=h,
        json={"message": "x", "expectedStatusToken": reviewed["statusToken"], "identity": ME},
    )
    problem = assert_problem(r, 409, "GIT_STATUS_CHANGED")
    current = _status(client, trusted, h)["statusToken"]
    assert problem["currentStatusToken"] == current != reviewed["statusToken"]
    assert_problem(
        client.post(
            _url(trusted, "unstage"),
            headers=h,
            json={"paths": ["b.tex"], "expectedStatusToken": reviewed["statusToken"]},
        ),
        409,
        "GIT_STATUS_CHANGED",
    )
    # Unstaged edits do not invalidate the token.
    (root / "main.tex").write_text("edit\n")
    assert _status(client, trusted, h)["statusToken"] == current
    assert git(root, "log", "--format=%s").stdout.split() == ["initial"]


def test_commit_requires_token_and_message(
    client: TestClient, trusted: dict, root: Path, h: dict[str, str]
) -> None:
    init_repo(root)
    for body in (
        {"message": "x"},
        {"message": "", "expectedStatusToken": "0" * 64},
        {"message": "   ", "expectedStatusToken": "0" * 64},
        {"message": "x", "expectedStatusToken": "nope"},
        {"message": "x", "expectedStatusToken": "0" * 64, "amend": True},
        {
            "message": "x",
            "expectedStatusToken": "0" * 64,
            "identity": {"name": "a<b", "email": "e@x"},
        },
    ):
        assert_problem(client.post(_url(trusted, "commit"), headers=h, json=body), 422)
    token = _status(client, trusted, h)["statusToken"]
    r = client.post(
        _url(trusted, "commit"),
        headers=h,
        json={"message": "x", "expectedStatusToken": token, "identity": ME},
    )
    assert_problem(r, 409, "GIT_NOTHING_STAGED")


def test_detached_head_blocks_commit(
    client: TestClient, trusted: dict, root: Path, h: dict[str, str]
) -> None:
    init_repo(root)
    git(root, "checkout", "--quiet", "--detach")
    (root / "main.tex").write_text("x\n")
    st = client.post(_url(trusted, "stage"), headers=h, json={"paths": ["main.tex"]}).json()
    assert st["detached"] and st["blockedReason"] == "detachedHead" and not st["canCommit"]
    r = client.post(
        _url(trusted, "commit"),
        headers=h,
        json={"message": "x", "expectedStatusToken": st["statusToken"], "identity": ME},
    )
    assert_problem(r, 409, "GIT_DETACHED_HEAD")


def test_init_refused_inside_parent_repository(
    client: TestClient, trusted: dict, workspace: Path, root: Path, h: dict[str, str]
) -> None:
    init_repo(workspace, commit=False)
    st = _status(client, trusted, h)
    assert st["repository"] is False and st["parentRepository"] is True
    assert_problem(client.post(_url(trusted, "init"), headers=h), 409, "GIT_PARENT_REPOSITORY")
    assert not (root / ".git").exists()


def test_unsafe_repository_config_is_refused(
    client: TestClient, trusted: dict, root: Path, tmp_path: Path, h: dict[str, str]
) -> None:
    init_repo(root)
    sentinel = tmp_path / "SENTINEL-fsmonitor"
    append_config(
        root,
        f"[core]\n\tfsmonitor = touch {sentinel}\n"
        f'[filter "evil"]\n\tsmudge = touch {sentinel}-smudge\n\tclean = touch {sentinel}-clean\n',
    )
    (root / ".gitattributes").write_text("*.tex filter=evil\n")
    (root / "main.tex").write_text("changed\n")
    for method, tail, body in (
        ("GET", "status", None),
        ("GET", "log", None),
        ("POST", "stage", {"paths": ["main.tex"]}),
    ):
        r = client.request(method, _url(trusted, tail), headers=h, json=body)
        problem = assert_problem(r, 409, "GIT_CONFIG_UNSAFE")
        assert {"core.fsmonitor", "filter.evil.smudge", "filter.evil.clean"} <= set(
            problem["unsafeKeys"]
        )
    r = client.get(_url(trusted, "diff"), headers=h, params={"path": "main.tex"})
    assert_problem(r, 409, "GIT_CONFIG_UNSAFE")
    assert list(tmp_path.glob("SENTINEL-*")) == []


def test_diff_endpoint_and_path_validation(
    client: TestClient, trusted: dict, root: Path, h: dict[str, str]
) -> None:
    init_repo(root)
    (root / "main.tex").write_text("\\documentclass{article}\nnew line\n")
    (root / "notes ü.tex").write_text("hola\n")
    r = client.get(_url(trusted, "diff"), headers=h, params={"path": "main.tex"})
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["staged"] is False and "+new line" in d["text"] and not d["binary"]
    r = client.get(_url(trusted, "diff"), headers=h, params={"path": "notes ü.tex"})
    assert r.json()["untracked"] is True and "+hola" in r.json()["text"]
    r = client.get(_url(trusted, "diff"), headers=h, params={"path": "main.tex", "staged": True})
    assert r.json()["text"] == ""
    for bad in ("../outside.tex", "/etc/passwd", ".git/config", "a\\b.tex"):
        r = client.get(_url(trusted, "diff"), headers=h, params={"path": bad})
        assert r.status_code == 422, (bad, r.text)
        r = client.post(_url(trusted, "stage"), headers=h, json={"paths": [bad]})
        assert r.status_code == 422, (bad, r.text)


def test_pathspec_magic_is_literal_over_http(
    client: TestClient, trusted: dict, root: Path, h: dict[str, str]
) -> None:
    init_repo(root)
    (root / "a.tex").write_text("a\n")
    r = client.post(_url(trusted, "stage"), headers=h, json={"paths": [":(glob)*.tex"]})
    assert_problem(r, 422, "GIT_PATHSPEC_NO_MATCH")
    assert _status(client, trusted, h)["staged"] == []


def test_hooks_do_not_run_on_commit_over_http(
    client: TestClient, trusted: dict, root: Path, tmp_path: Path, h: dict[str, str]
) -> None:
    from git_helpers import write_hook

    init_repo(root)
    for name in ("pre-commit", "commit-msg", "post-commit"):
        write_hook(root, name, tmp_path / f"SENTINEL-{name}")
    (root / "main.tex").write_text("x\n")
    st = client.post(_url(trusted, "stage"), headers=h, json={"paths": ["main.tex"]}).json()
    r = client.post(
        _url(trusted, "commit"),
        headers=h,
        json={"message": "x", "expectedStatusToken": st["statusToken"], "identity": ME},
    )
    assert r.status_code == 200, r.text
    assert list(tmp_path.glob("SENTINEL-*")) == []


def test_saved_files_emit_debounced_git_hint(client: TestClient, trusted: dict, root: Path) -> None:
    init_repo(root)
    container = client.app.state.container  # type: ignore[attr-defined]
    container.git._hint_delay = 0.05
    seen = _events(client)
    for _ in range(3):  # coalesced into one hint
        container.bus.publish(trusted["id"], "document.changed", {"path": "main.tex"})
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline and not any(e.type == "git.changed" for e in seen):
        time.sleep(0.02)
    time.sleep(0.2)
    hints = [e for e in seen if e.type == "git.changed"]
    assert len(hints) == 1 and hints[0].data == {"reason": "files", "head": None}


def test_identity_setting_and_doctor(
    client: TestClient, h: dict[str, str], make_token: Callable[..., str]
) -> None:
    assert client.get("/api/v1/git/identity", headers=h).json() == {"identity": None}
    assert client.put("/api/v1/git/identity", headers=h, json={"identity": ME}).json() == {
        "identity": ME
    }
    r = client.put(
        "/api/v1/git/identity", headers=h, json={"identity": {"name": "x", "email": "bad"}}
    )
    assert_problem(r, 422)
    assert client.put("/api/v1/git/identity", headers=h, json={"identity": None}).json() == {
        "identity": None
    }
    doctor = client.get("/api/v1/doctor", headers=h).json()
    git_check = next(c for c in doctor["checks"] if c["name"] == "git")
    assert git_check["status"] == "ok" and git_check["detail"].startswith("git ")


def test_commit_blocked_while_proposal_pending_for_staged_file(
    client: TestClient,
    trusted: dict,
    root: Path,
    h: dict[str, str],
    make_token: Callable[..., str],
) -> None:
    import difflib
    import hashlib

    init_repo(root)
    base = "alpha\nbeta\n"
    (root / "doc.tex").write_text(base)
    git(root, "add", "--", "doc.tex")
    git(root, "commit", "--quiet", "-m", "doc")
    mcp = bearer(make_token(kind="mcp", scopes=["patches:propose"], project_id=trusted["id"]))
    diff = "".join(
        difflib.unified_diff(
            base.splitlines(keepends=True),
            ["alpha\n", "BETA\n"],
            fromfile="a/doc.tex",
            tofile="b/doc.tex",
        )
    )
    r = client.post(
        f"/api/v1/projects/{trusted['id']}/proposals",
        json={
            "path": "doc.tex",
            "baseHash": hashlib.sha256(base.encode()).hexdigest(),
            "unifiedDiff": diff,
        },
        headers=mcp | {"Idempotency-Key": "p1"},
    )
    assert r.status_code == 201, r.text
    (root / "doc.tex").write_text("alpha\nhuman edit\n")
    (root / "other.tex").write_text("o\n")
    st = client.post(_url(trusted, "stage"), headers=h, json={"paths": ["doc.tex"]}).json()
    body = {"message": "x", "expectedStatusToken": st["statusToken"], "identity": ME}
    problem = assert_problem(
        client.post(_url(trusted, "commit"), headers=h, json=body), 409, "GIT_PROPOSAL_PENDING"
    )
    assert problem["paths"] == ["doc.tex"]
    # Files without a pending proposal still commit.
    client.post(_url(trusted, "unstage"), headers=h, json={"paths": ["doc.tex"]})
    st = client.post(_url(trusted, "stage"), headers=h, json={"paths": ["other.tex"]}).json()
    body["expectedStatusToken"] = st["statusToken"]
    assert client.post(_url(trusted, "commit"), headers=h, json=body).status_code == 200
