"""M10-02/03: patch proposals (propose → human approve → apply by proposer) and activity."""

from __future__ import annotations

import difflib
import json
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from api_helpers import CLI, assert_problem
from api_helpers import mcp as mcp_headers
from fastapi.testclient import TestClient
from files_helpers import bus_events, purl, register_thesis, sha
from sqlalchemy import select, update

from latex_api.domain.proposals import proposal_digest
from latex_api.infrastructure.db import tables as t
from latex_api.infrastructure.db.timefmt import to_db
from latex_api.main import create_app

BASE = "\\section{Intro}\nalpha\nbeta\ngamma\n\\end{document}\n"


@pytest.fixture
def settings(settings):
    return settings.model_copy(update={"watcher_enabled": False})


@pytest.fixture
def thesis(client, projects_root: Path) -> dict:
    return register_thesis(client, projects_root)


@pytest.fixture
def root(projects_root: Path, thesis) -> Path:
    return projects_root / "thesis"


@pytest.fixture
def doc(root: Path) -> Path:
    path = root / "doc.tex"
    path.write_bytes(BASE.encode())
    return path


@pytest.fixture
def mcp() -> dict[str, str]:
    """The agent that proposes and applies (one ``latexws-mcp`` process)."""
    return mcp_headers(label="agent")


@pytest.fixture
def human() -> dict[str, str]:
    """A human CLI reviewer (a different client key than the proposing agent)."""
    return dict(CLI)


def udiff(old: str, new: str, path: str = "doc.tex") -> str:
    return "".join(
        difflib.unified_diff(
            old.splitlines(keepends=True),
            new.splitlines(keepends=True),
            fromfile=f"a/{path}",
            tofile=f"b/{path}",
        )
    )


EDITED = BASE.replace("beta\n", "BETA\n")


def propose(client, pid, headers, *, diff=None, path="doc.tex", base=None, key="k1"):
    h = dict(headers)
    if key is not None:
        h["Idempotency-Key"] = key
    body = {
        "path": path,
        "baseHash": base or sha(BASE.encode()),
        "unifiedDiff": diff if diff is not None else udiff(BASE, EDITED),
    }
    return client.post(purl(pid, "proposals"), json=body, headers=h)


def approve(client, pid, prop, headers, **override):
    body = {"digest": prop["digest"], "baseHash": prop["baseHash"], **override}
    return client.post(purl(pid, f"proposals/{prop['id']}/approve"), json=body, headers=headers)


def reject(client, pid, prop, headers):
    return client.post(
        purl(pid, f"proposals/{prop['id']}/reject"),
        headers={**headers, "Content-Type": "application/json"},
    )


def apply_(client, pid, prop, headers, digest=None):
    body = {"digest": digest or prop["digest"]}
    return client.post(purl(pid, f"proposals/{prop['id']}/apply"), json=body, headers=headers)


def approved(client, pid, mcp, human, **kw) -> dict:
    r = propose(client, pid, mcp, **kw)
    assert r.status_code == 201, r.text
    a = approve(client, pid, r.json(), human)
    assert a.status_code == 200, a.text
    return a.json()


def set_row(client, proposal_id: str, **values) -> None:
    engine = client.app.state.container.engine
    with engine.begin() as conn:
        conn.execute(
            update(t.patch_proposal).where(t.patch_proposal.c.id == proposal_id).values(**values)
        )


def audit_rows(client, pid: str) -> list[dict]:
    engine = client.app.state.container.engine
    with engine.connect() as conn:
        rows = conn.execute(
            select(t.audit_event)
            .where(t.audit_event.c.project_id == pid)
            .order_by(t.audit_event.c.id)
        )
        return [dict(r._mapping) for r in rows]


# --- happy path -----------------------------------------------------------------------


def test_propose_approve_apply_happy_path(client, thesis, doc, mcp, human) -> None:
    pid = thesis["id"]
    r = propose(client, pid, mcp)
    assert r.status_code == 201, r.text
    prop = r.json()
    assert prop["status"] == "pending"
    assert prop["path"] == "doc.tex"
    assert prop["proposerKind"] == "mcp" and prop["proposerLabel"] == "agent"
    assert prop["approvedByKind"] is None and prop["approvedByLabel"] is None
    assert (prop["additions"], prop["deletions"]) == (1, 1)
    assert prop["unifiedDiff"].startswith("--- a/doc.tex\n+++ b/doc.tex\n@@ -1,5 +1,5 @@\n")
    assert prop["digest"] == proposal_digest(
        pid, "doc.tex", sha(BASE.encode()), prop["unifiedDiff"]
    )
    assert doc.read_bytes() == BASE.encode()  # proposing never writes

    # the agent sees its own proposal; it cannot apply before approval
    assert client.get(purl(pid, f"proposals/{prop['id']}"), headers=mcp).status_code == 200
    assert_problem(apply_(client, pid, prop, mcp), 409, "PROPOSAL_NOT_APPROVED")

    a = approve(client, pid, prop, human)
    assert a.status_code == 200, a.text
    assert a.json()["status"] == "approved" and a.json()["approvedByKind"] == "cli"
    assert a.json()["approvedByLabel"] is None
    assert prop["proposerLabel"] == "agent" and "proposerId" not in prop
    assert "approvedBy" not in a.json()

    done = apply_(client, pid, prop, mcp)
    assert done.status_code == 200, done.text
    body = done.json()
    assert body["status"] == "applied"
    assert body["resultHash"] == sha(EDITED.encode())
    assert doc.read_bytes() == EDITED.encode()
    # idempotent retry returns the applied proposal again, writes nothing
    again = apply_(client, pid, prop, mcp)
    assert again.status_code == 200 and again.json()["status"] == "applied"

    listed = client.get(purl(pid, "proposals"), headers=human).json()
    assert [p["id"] for p in listed["items"]] == [prop["id"]]
    assert "unifiedDiff" not in listed["items"][0]


def test_events_and_audit_never_carry_content(client, thesis, doc, mcp, human) -> None:
    pid = thesis["id"]
    prop = approved(client, pid, mcp, human)
    assert apply_(client, pid, prop, mcp).status_code == 200
    events = bus_events(client, pid)
    changes = [e["data"] for e in events if e["type"] == "proposal.changed"]
    assert [c["status"] for c in changes] == ["pending", "approved", "applying", "applied"]
    for c in changes:
        assert set(c) == {"id", "status", "path"}
    doc_events = [e["data"] for e in events if e["type"] == "document.changed"]
    assert doc_events == [{"path": "doc.tex", "diskHash": sha(EDITED.encode()), "origin": "mcp"}]

    rows = [r for r in audit_rows(client, pid) if r["action"].startswith("proposal.")]
    assert [r["action"] for r in rows] == [
        "proposal.propose",
        "proposal.approve",
        "proposal.apply.start",
        "proposal.apply",
    ]
    dump = json.dumps([r["metadata_json"] for r in rows]) + json.dumps(events)
    for secret in ("BETA", "beta", "alpha", "@@"):
        assert secret not in dump

    # activity feed: humans only, metadata only, cursor pagination
    act = client.get(purl(pid, "activity"), params={"limit": 2}, headers=human)
    assert act.status_code == 200, act.text
    page = act.json()
    assert [i["action"] for i in page["items"]] == ["proposal.apply", "proposal.apply.start"]
    assert page["items"][0]["clientKind"] == "mcp"
    assert page["items"][0]["clientLabel"] == "agent"
    assert "principalKind" not in page["items"][0]
    assert page["nextCursor"]
    nxt = client.get(
        purl(pid, "activity"), params={"limit": 200, "cursor": page["nextCursor"]}, headers=human
    ).json()
    assert nxt["items"][0]["action"] == "proposal.approve"
    assert nxt["items"][0]["clientKind"] == "cli" and nxt["items"][0]["clientLabel"] is None
    assert "BETA" not in json.dumps(nxt)
    assert_problem(client.get(purl(pid, "activity"), headers=mcp), 403, "HUMAN_REQUIRED")
    bad = client.get(purl(pid, "activity"), params={"cursor": "!!"}, headers=human)
    assert_problem(bad, 422, "CURSOR_INVALID")


# --- pagination contract (frontend: cursor, limit <= 200, nextCursor) ----------------------


def _walk(client, pid: str, resource: str, headers, *, limit: int, **params) -> list[list[dict]]:
    """Follow ``nextCursor`` until it is null; returns the pages."""
    pages: list[list[dict]] = []
    cursor = None
    for _ in range(50):
        query = {"limit": limit, **params, **({"cursor": cursor} if cursor else {})}
        r = client.get(purl(pid, resource), params=query, headers=headers)
        assert r.status_code == 200, r.text
        body = r.json()
        assert set(body) == {"items", "nextCursor"}
        pages.append(body["items"])
        cursor = body["nextCursor"]
        if cursor is None:
            return pages
    raise AssertionError("pagination does not terminate")


def test_proposals_and_activity_cursor_pagination(client, thesis, doc, mcp, human) -> None:
    pid = thesis["id"]
    ids = []
    for n in range(5):
        r = propose(client, pid, mcp, key=f"page-{n}")
        assert r.status_code == 201, r.text
        ids.append(r.json()["id"])
    reject_target = client.get(purl(pid, "proposals"), headers=human).json()["items"][0]
    assert reject(client, pid, reject_target, human).status_code == 200

    # proposals: newest first, no duplicates or gaps for any page size, nextCursor null at the end
    everything = client.get(purl(pid, "proposals"), params={"limit": 200}, headers=human).json()
    assert everything["nextCursor"] is None
    expected = [p["id"] for p in everything["items"]]
    assert sorted(expected) == sorted(ids) and len(expected) == 5
    for size in (1, 2, 3, 5, 6):
        pages = _walk(client, pid, "proposals", human, limit=size)
        assert [p["id"] for page in pages for p in page] == expected, size
        assert all(len(page) <= size for page in pages)
        assert len(pages) == -(-len(expected) // size)  # no empty trailing page
    exact_page = client.get(purl(pid, "proposals"), params={"limit": 5}, headers=human).json()
    assert exact_page["nextCursor"] is None  # exactly full page: no phantom next page
    filtered = _walk(client, pid, "proposals", human, limit=2, status="pending")
    assert len([p for page in filtered for p in page]) == 4
    assert all(p["status"] == "pending" for page in filtered for p in page)
    # the cursor of one query keeps working while newer items are added (stable, no repeats)
    first = client.get(purl(pid, "proposals"), params={"limit": 2}, headers=human).json()
    assert first["nextCursor"]
    assert propose(client, pid, mcp, key="page-new").status_code == 201
    rest = client.get(
        purl(pid, "proposals"), params={"limit": 200, "cursor": first["nextCursor"]}, headers=human
    ).json()
    assert [p["id"] for p in rest["items"]] == expected[2:]

    # limit bounds and cursor validation (422 problem+json)
    for bad_limit in (0, 201, -1):
        r = client.get(purl(pid, "proposals"), params={"limit": bad_limit}, headers=human)
        assert r.status_code == 422, bad_limit
        r = client.get(purl(pid, "activity"), params={"limit": bad_limit}, headers=human)
        assert r.status_code == 422, bad_limit
    assert_problem(
        client.get(purl(pid, "proposals"), params={"cursor": "!!"}, headers=human),
        422,
        "CURSOR_INVALID",
    )
    # agents only page through their own client's proposals
    mine = _walk(client, pid, "proposals", mcp, limit=2)
    assert len([p for page in mine for p in page]) == 6

    # activity: newest first by id, same envelope
    allrows = client.get(purl(pid, "activity"), params={"limit": 200}, headers=human).json()
    assert allrows["nextCursor"] is None and len(allrows["items"]) >= 7
    ordered = [a["id"] for a in allrows["items"]]
    assert ordered == sorted(ordered, reverse=True)
    for size in (1, 3, len(ordered), len(ordered) + 1):
        pages = _walk(client, pid, "activity", human, limit=size)
        assert [a["id"] for page in pages for a in page] == ordered, size
    exact = client.get(purl(pid, "activity"), params={"limit": len(ordered)}, headers=human).json()
    assert exact["nextCursor"] is None


# --- idempotency -----------------------------------------------------------------------


def test_idempotency_key_required_same_payload_same_proposal(client, thesis, doc, mcp) -> None:
    pid = thesis["id"]
    assert_problem(propose(client, pid, mcp, key=None), 422, "IDEMPOTENCY_KEY_REQUIRED")
    first = propose(client, pid, mcp, key="same")
    assert first.status_code == 201
    replay = propose(client, pid, mcp, key="same")
    assert replay.status_code == 200
    assert replay.json()["id"] == first.json()["id"]
    # CRLF transport of the same diff is the same canonical payload
    crlf = udiff(BASE, EDITED).replace("\n", "\r\n")
    assert propose(client, pid, mcp, key="same", diff=crlf).json()["id"] == first.json()["id"]
    other = propose(client, pid, mcp, key="same", diff=udiff(BASE, BASE.replace("alpha", "A")))
    assert_problem(other, 409, "IDEMPOTENCY_KEY_REUSED")
    assert propose(client, pid, mcp, key="new").json()["id"] != first.json()["id"]
    events = [e for e in bus_events(client, pid) if e["type"] == "proposal.changed"]
    assert len(events) == 2


# --- client rules --------------------------------------------------------------------------


def test_idempotency_key_is_scoped_per_client(client, thesis, doc, mcp, human) -> None:
    pid = thesis["id"]
    other_agent = mcp_headers(client_id=str(uuid4()), label="second")
    diff_a, diff_b = udiff(BASE, EDITED), udiff(BASE, BASE.replace("alpha", "A"))
    first = propose(client, pid, mcp, key="shared", diff=diff_a)
    assert first.status_code == 201
    # the same key from another agent (and from a human) is an independent request
    second = propose(client, pid, other_agent, key="shared", diff=diff_b)
    assert second.status_code == 201 and second.json()["id"] != first.json()["id"]
    third = propose(client, pid, human, key="shared", diff=diff_b)
    assert third.status_code == 201 and third.json()["id"] not in (
        first.json()["id"],
        second.json()["id"],
    )
    # each client still replays its own
    again = propose(client, pid, mcp, key="shared", diff=diff_a)
    assert again.status_code == 200 and again.json()["id"] == first.json()["id"]
    assert_problem(propose(client, pid, mcp, key="shared", diff=diff_b), 409)


def test_any_client_can_propose_and_mcp_sees_only_its_own(client, browser, thesis, doc, mcp, human):
    pid = thesis["id"]
    other_agent = mcp_headers(client_id=str(uuid4()), label="second")
    mine = propose(client, pid, mcp, key="m").json()
    theirs = propose(client, pid, other_agent, key="o", diff=udiff(BASE, BASE + "x\n")).json()
    by_cli = propose(client, pid, human, key="c", diff=udiff(BASE, BASE + "y\n"))
    by_web = propose(client, pid, browser, key="w", diff=udiff(BASE, BASE + "z\n"))
    assert by_cli.status_code == 201 and by_cli.json()["proposerKind"] == "cli"
    assert by_web.status_code == 201 and by_web.json()["proposerKind"] == "web"
    assert theirs["proposerLabel"] == "second"

    def ids(headers) -> set[str]:
        r = client.get(purl(pid, "proposals"), headers=headers)
        assert r.status_code == 200, r.text
        return {p["id"] for p in r.json()["items"]}

    everything = {mine["id"], theirs["id"], by_cli.json()["id"], by_web.json()["id"]}
    assert ids(mcp) == {mine["id"]}
    assert ids(other_agent) == {theirs["id"]}
    assert ids(human) == everything and ids(browser) == everything
    # reading another agent's proposal looks like "not found"; humans see every one
    assert_problem(client.get(purl(pid, f"proposals/{theirs['id']}"), headers=mcp), 404)
    assert client.get(purl(pid, f"proposals/{theirs['id']}"), headers=human).status_code == 200
    assert client.get(purl(pid, f"proposals/{mine['id']}"), headers=other_agent).status_code == 404


def test_mcp_cannot_approve_or_reject(client, thesis, doc, mcp) -> None:
    pid = thesis["id"]
    other_agent = mcp_headers(client_id=str(uuid4()), label="second")
    prop = propose(client, pid, mcp).json()
    # self-approval and approval by another agent: both refused (self-declared, best effort)
    assert_problem(approve(client, pid, prop, mcp), 403, "HUMAN_REQUIRED")
    assert_problem(approve(client, pid, prop, other_agent), 403, "HUMAN_REQUIRED")
    assert_problem(reject(client, pid, prop, mcp), 403, "HUMAN_REQUIRED")
    got = client.get(purl(pid, f"proposals/{prop['id']}"), headers=mcp).json()
    assert got["status"] == "pending"
    denied = [r for r in audit_rows(client, pid) if r["outcome"] == "denied"]
    assert {r["action"] for r in denied} >= {"proposal.approve", "proposal.reject"}


def test_human_proposer_cannot_self_approve(client, browser, thesis, doc) -> None:
    pid = thesis["id"]
    prop = propose(client, pid, CLI).json()
    assert prop["proposerKind"] == "cli"
    assert_problem(approve(client, pid, prop, CLI), 403, "SELF_APPROVAL_FORBIDDEN")
    # the client key is the declared client id, else the kind: a web reviewer is a different key
    assert approve(client, pid, prop, browser).status_code == 200
    web_prop = propose(client, pid, browser, key="w", diff=udiff(BASE, BASE + "x\n")).json()
    assert_problem(approve(client, pid, web_prop, browser), 403, "SELF_APPROVAL_FORBIDDEN")
    # two CLI processes with distinct client ids are distinct keys
    first = {**CLI, "X-Latexws-Client-Id": str(uuid4())}
    second = {**CLI, "X-Latexws-Client-Id": str(uuid4())}
    third = propose(client, pid, first, key="x", diff=udiff(BASE, BASE + "y\n")).json()
    assert_problem(approve(client, pid, third, first), 403, "SELF_APPROVAL_FORBIDDEN")
    assert approve(client, pid, third, second).status_code == 200


def test_browser_can_approve_and_reject(client, browser, thesis, doc, mcp) -> None:
    pid = thesis["id"]
    prop = propose(client, pid, mcp, key="a").json()
    r = approve(client, pid, prop, browser)
    assert r.status_code == 200, r.text
    assert r.json()["approvedByKind"] == "web" and r.json()["approvedByLabel"] is None
    other = propose(client, pid, mcp, key="b", diff=udiff(BASE, BASE + "x\n")).json()
    rej = reject(client, pid, other, browser)
    assert rej.status_code == 200 and rej.json()["status"] == "rejected"
    assert rej.json()["unifiedDiff"] is None and rej.json()["additions"] is None  # purged
    with client.app.state.container.engine.connect() as conn:
        text = conn.execute(
            select(t.patch_proposal.c.patch_text).where(t.patch_proposal.c.id == other["id"])
        ).scalar_one()
    assert text == ""
    assert_problem(approve(client, pid, other, browser), 409, "PROPOSAL_NOT_PENDING")


def test_apply_by_a_different_client_forbidden(client, thesis, doc, mcp, human):
    pid = thesis["id"]
    prop = approved(client, pid, mcp, human)
    other = mcp_headers(client_id=str(uuid4()), label="second")
    assert_problem(apply_(client, pid, prop, other), 403, "PROPOSAL_CLIENT_MISMATCH")
    # the other agent cannot even see it; the human reviewer is not the proposer either
    assert_problem(client.get(purl(pid, f"proposals/{prop['id']}"), headers=other), 404)
    assert_problem(apply_(client, pid, prop, human), 403, "PROPOSAL_CLIENT_MISMATCH")
    assert client.get(purl(pid, "proposals"), headers=other).json()["items"] == []
    assert doc.read_bytes() == BASE.encode()
    # the proposing agent (same client id) still can
    assert apply_(client, pid, prop, mcp).status_code == 200


def test_proposal_ids_are_project_scoped(client, thesis, doc, projects_root, mcp):
    pid = thesis["id"]
    other = register_thesis(client, projects_root, name="other")
    mine = propose(client, pid, mcp)
    r = client.get(purl(other["id"], f"proposals/{mine.json()['id']}"), headers=CLI)
    assert_problem(r, 404, "PROPOSAL_NOT_FOUND")
    assert client.get(purl(other["id"], "proposals"), headers=CLI).json()["items"] == []


# --- apply preconditions -----------------------------------------------------------------


def test_digest_replay_with_altered_diff(client, thesis, doc, mcp, human) -> None:
    pid = thesis["id"]
    prop = approved(client, pid, mcp, human, key="good")
    evil = propose(client, pid, mcp, key="evil", diff=udiff(BASE, BASE.replace("gamma", "rm")))
    assert evil.status_code == 201
    # applying the unapproved proposal with the approved digest
    assert_problem(apply_(client, pid, evil.json(), mcp, prop["digest"]), 409)
    # approving/applying with a digest that is not the reviewed one
    assert_problem(apply_(client, pid, prop, mcp, evil.json()["digest"]), 409)
    wrong = approve(client, pid, evil.json(), human, digest=prop["digest"])
    assert_problem(wrong, 409, "PROPOSAL_DIGEST_MISMATCH")
    # tampering with the stored diff after approval is detected (digest re-verified)
    tampered = prop["unifiedDiff"].replace("+BETA", "+EVIL")
    set_row(client, prop["id"], patch_text=tampered)
    assert_problem(apply_(client, pid, prop, mcp), 409, "PROPOSAL_MODIFIED")
    assert doc.read_bytes() == BASE.encode()


def test_stale_base_hash(client, thesis, doc, mcp, human) -> None:
    pid = thesis["id"]
    r = propose(client, pid, mcp, base="0" * 64)
    body = assert_problem(r, 412, "BASE_HASH_STALE")
    assert body["currentHash"] == sha(BASE.encode())
    prop = approved(client, pid, mcp, human)
    doc.write_bytes((BASE + "external edit\n").encode())
    assert_problem(apply_(client, pid, prop, mcp), 409, "PROPOSAL_CONFLICT")
    assert doc.read_bytes() == (BASE + "external edit\n").encode()
    got = client.get(purl(pid, f"proposals/{prop['id']}"), headers=human).json()
    assert got["status"] == "conflict"
    assert_problem(apply_(client, pid, prop, mcp), 409, "PROPOSAL_NOT_APPROVED")


def test_dirty_buffer_and_draft_block_apply(client, browser, thesis, doc, mcp, human) -> None:
    pid = thesis["id"]
    prop = approved(client, pid, mcp, human)
    lease = client.post(purl(pid, "lease"), json={"dirtyPaths": ["doc.tex"]}, headers=browser)
    assert lease.status_code in (200, 201), lease.text
    assert_problem(apply_(client, pid, prop, mcp), 409, "DIRTY_DOCUMENT")
    gen = lease.json()["generation"]
    client.put(purl(pid, "lease"), json={"generation": gen, "dirtyPaths": []}, headers=browser)
    draft = {
        "path": "doc.tex", "text": "draft", "baseHash": None, "eol": "LF", "bom": False,
        "generation": gen, "bufferVersion": 1,
    }  # fmt: skip
    assert client.put(purl(pid, "drafts"), json=draft, headers=browser).status_code in (200, 201)
    assert_problem(apply_(client, pid, prop, mcp), 409, "DIRTY_DOCUMENT")
    assert doc.read_bytes() == BASE.encode()
    # still approved: once the editor is clean the agent can apply
    assert client.get(purl(pid, f"proposals/{prop['id']}"), headers=mcp).json()["status"] == (
        "approved"
    )
    r = client.delete(
        purl(pid, "drafts"), params={"path": "doc.tex", "generation": gen, "bufferVersion": 1},
        headers={**browser, "Content-Type": "application/json"},
    )  # fmt: skip
    assert r.status_code in (200, 204), r.text
    assert apply_(client, pid, prop, mcp).status_code == 200


def test_expired_proposals(client, thesis, doc, mcp, human) -> None:
    pid = thesis["id"]
    past = to_db(datetime.now(UTC) - timedelta(seconds=1))
    pending = propose(client, pid, mcp, key="p").json()
    set_row(client, pending["id"], expires_at=past)
    assert_problem(approve(client, pid, pending, human), 409, "PROPOSAL_EXPIRED")
    got = client.get(purl(pid, f"proposals/{pending['id']}"), headers=human).json()
    assert got["status"] == "expired" and got["unifiedDiff"] is None

    prop = approved(client, pid, mcp, human, key="a")
    expires = datetime.fromisoformat(prop["expiresAt"].replace("Z", "+00:00"))
    assert expires > datetime.now(UTC) + timedelta(minutes=14)  # fresh window from approval
    set_row(client, prop["id"], expires_at=past)
    assert_problem(apply_(client, pid, prop, mcp), 409, "PROPOSAL_EXPIRED")
    assert doc.read_bytes() == BASE.encode()
    statuses = [
        e["data"]["status"] for e in bus_events(client, pid) if e["type"] == "proposal.changed"
    ]
    assert statuses.count("expired") == 2
    listed = client.get(purl(pid, "proposals"), params={"status": "expired"}, headers=human)
    assert len(listed.json()["items"]) == 2


def test_background_sweep_expires_without_any_access(settings, projects_root, human, mcp) -> None:
    """A 1.5 s TTL and a 0.1 s sweep: nobody reads the proposals, yet they expire, lose their
    diff text, publish ``proposal.changed`` and leave a system audit row."""
    fast = settings.model_copy(update={"proposal_ttl_seconds": 1.5, "proposal_sweep_seconds": 0.1})
    with TestClient(create_app(fast)) as client:
        thesis = register_thesis(client, projects_root)
        (projects_root / "thesis" / "doc.tex").write_bytes(BASE.encode())
        pid = thesis["id"]
        pending = propose(client, pid, mcp, key="p").json()
        waiting = approved(client, pid, mcp, human, key="a")
        keep = propose(client, pid, mcp, key="r").json()
        assert reject(client, pid, keep, human).status_code == 200
        assert pending["status"] == "pending" and waiting["status"] == "approved"

        engine = client.app.state.container.engine

        def rows() -> dict[str, tuple[str, str]]:
            with engine.connect() as conn:
                found = conn.execute(select(t.patch_proposal))
                return {r.id: (r.status, r.patch_text) for r in found}

        deadline = time.monotonic() + 8
        while any(rows()[i][0] != "expired" for i in (pending["id"], waiting["id"])):
            assert time.monotonic() < deadline, "sweep did not expire the proposals"
            time.sleep(0.05)  # no API call here: only the sweeper can have moved the rows
        state = rows()
        assert state[pending["id"]] == ("expired", "")  # diff text purged
        assert state[waiting["id"]] == ("expired", "")
        assert state[keep["id"]][0] == "rejected"  # terminal rows are untouched

        changed = [
            e["data"]
            for e in bus_events(client, pid)
            if e["type"] == "proposal.changed" and e["data"]["status"] == "expired"
        ]
        assert sorted(c["id"] for c in changed) == sorted([pending["id"], waiting["id"]])
        assert all(set(c) == {"id", "status", "path"} for c in changed)  # never diff content
        expiries = [a for a in audit_rows(client, pid) if a["action"] == "proposal.expire"]
        assert len(expiries) == 2
        assert all(a["client_kind"] is None and a["request_id"] == "system" for a in expiries)
        assert {json.loads(a["metadata_json"])["from"] for a in expiries} == {
            "pending",
            "approved",
        }
        assert "patch_text" not in " ".join(a["metadata_json"] for a in expiries)
        got = client.get(purl(pid, f"proposals/{pending['id']}"), headers=human).json()
        assert got["status"] == "expired" and got["unifiedDiff"] is None
        # the approved one cannot be applied any more
        assert_problem(apply_(client, pid, waiting, mcp), 409, "PROPOSAL_EXPIRED")
    # TTL setting reaches the service (fresh proposal window = configured TTL)
    expires = datetime.fromisoformat(pending["expiresAt"].replace("Z", "+00:00"))
    created = datetime.fromisoformat(pending["createdAt"].replace("Z", "+00:00"))
    assert timedelta(seconds=1.4) < expires - created < timedelta(seconds=1.6)


# --- patch validation ------------------------------------------------------------------------


def test_oversized_patch(client, thesis, doc, mcp) -> None:
    pid = thesis["id"]
    big = udiff(BASE, BASE + "x" * 70_000 + "\n")
    assert_problem(propose(client, pid, mcp, diff=big), 413, "PATCH_TOO_LARGE")
    many = udiff(BASE, BASE + "y\n" * 2100)
    assert_problem(propose(client, pid, mcp, diff=many), 413, "PATCH_TOO_LARGE")


GIT_HEADER = "diff --git a/doc.tex b/doc.tex\n"


@pytest.mark.parametrize(
    ("diff", "code"),
    [
        (udiff(BASE, EDITED) + udiff(BASE, EDITED, "other.tex"), "PATCH_MULTI_FILE"),
        (
            GIT_HEADER + "similarity index 90%\nrename from doc.tex\nrename to new.tex\n",
            "PATCH_RENAME",
        ),
        (udiff(BASE, EDITED).replace("+++ b/doc.tex", "+++ b/new.tex"), "PATCH_RENAME"),
        (udiff(BASE, EDITED, "main.tex"), "PATCH_PATH_MISMATCH"),
        (GIT_HEADER + "Binary files a/doc.tex and b/doc.tex differ\n", "PATCH_BINARY"),
        (GIT_HEADER + "GIT binary patch\nliteral 0\n", "PATCH_BINARY"),
        (GIT_HEADER + "old mode 100644\nnew mode 100755\n", "PATCH_MODE_CHANGE"),
        (
            "--- /dev/null\n+++ b/doc.tex\n@@ -0,0 +1 @@\n+x\n",
            "PATCH_CREATE_DELETE",
        ),
        ("--- a/doc.tex\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n", "PATCH_CREATE_DELETE"),
        # fuzzy hunks: wrong offset, wrong context, whitespace-stripped context, bad counts
        (udiff(BASE, EDITED).replace("@@ -1,5 +1,5 @@", "@@ -2,5 +2,5 @@"), "PATCH_DOES_NOT_APPLY"),
        (udiff(BASE, EDITED).replace(" alpha", " alpah"), "PATCH_DOES_NOT_APPLY"),
        (udiff(BASE, EDITED).replace(" alpha\n", "\n"), "PATCH_HUNK_INVALID"),
        (udiff(BASE, EDITED).replace("@@ -1,5 +1,5 @@", "@@ -1,4 +1,4 @@"), "PATCH_HUNK_INVALID"),
        (udiff(BASE, EDITED).replace("@@ -1,5 +1,5 @@", "@@ -1,5 +2,5 @@"), "PATCH_HUNK_INVALID"),
        ("--- a/doc.tex\n+++ b/doc.tex\n", "PATCH_EMPTY"),
        ("not a diff\n", "PATCH_INVALID"),
        (udiff(BASE, EDITED).replace("+BETA", "+BE\x00TA"), "PATCH_BINARY"),
        (udiff(BASE, EDITED).replace("+BETA\n", "+BETA\r"), "PATCH_INVALID"),
    ],
)
def test_disallowed_or_malformed_diffs_rejected(client, thesis, doc, mcp, diff, code) -> None:
    r = propose(client, thesis["id"], mcp, diff=diff)
    assert_problem(r, 422, code)
    assert doc.read_bytes() == BASE.encode()


def test_target_must_be_existing_regular_utf8_file(client, thesis, root, mcp) -> None:
    pid = thesis["id"]
    missing = propose(client, pid, mcp, path="missing.tex", diff=udiff(BASE, EDITED, "missing.tex"))
    assert_problem(missing, 404, "DOCUMENT_NOT_FOUND")
    raw = b"a\x00b\nx\ny\n"
    (root / "bin.tex").write_bytes(raw)
    diff = "--- a/bin.tex\n+++ b/bin.tex\n@@ -3 +3 @@\n-y\n+z\n"
    r = propose(client, pid, mcp, path="bin.tex", diff=diff, base=sha(raw))
    assert_problem(r, 422, "UNSUPPORTED_ENCODING")
    (root / "latin1.tex").write_bytes(b"caf\xe9\nx\n")
    diff = "--- a/latin1.tex\n+++ b/latin1.tex\n@@ -2 +2 @@\n-x\n+z\n"
    r = propose(client, pid, mcp, path="latin1.tex", diff=diff, base=sha(b"caf\xe9\nx\n"))
    assert_problem(r, 422, "UNSUPPORTED_ENCODING")
    (root / "link.tex").symlink_to(root / "main.tex")
    data = (root / "main.tex").read_bytes()
    r = propose(
        client, pid, mcp, path="link.tex", base=sha(data),
        diff=udiff(data.decode(), data.decode() + "x\n", "link.tex"),
    )  # fmt: skip
    assert_problem(r, 422, "PATH_SYMLINK")
    assert_problem(propose(client, pid, mcp, path="../escape.tex"), 422)


def test_crlf_and_bom_preserved(client, thesis, root, mcp, human) -> None:
    pid = thesis["id"]
    raw = ("\ufeff" + BASE.replace("\n", "\r\n")).encode()
    (root / "win.tex").write_bytes(raw)
    # the diff is computed against the LF-normalized text (as GET …/document returns it)
    snap = client.get(purl(pid, "document"), params={"path": "win.tex"}, headers=human).json()
    assert snap["text"] == BASE and snap["eol"] == "CRLF" and snap["bom"] is True
    diff = udiff(snap["text"], EDITED, "win.tex")
    prop = approved(client, pid, mcp, human, path="win.tex", diff=diff, base=snap["diskHash"])
    r = apply_(client, pid, prop, mcp)
    assert r.status_code == 200, r.text
    expected = ("\ufeff" + EDITED.replace("\n", "\r\n")).encode()
    assert (root / "win.tex").read_bytes() == expected
    assert r.json()["resultHash"] == sha(expected)


def test_no_newline_at_end_of_file(client, thesis, root, mcp, human) -> None:
    pid = thesis["id"]
    (root / "tail.tex").write_bytes(b"one\ntwo")
    diff = (
        "--- a/tail.tex\n+++ b/tail.tex\n@@ -1,2 +1,2 @@\n one\n-two\n"
        "\\ No newline at end of file\n+three\n\\ No newline at end of file\n"
    )
    prop = approved(client, pid, mcp, human, path="tail.tex", diff=diff, base=sha(b"one\ntwo"))
    assert apply_(client, pid, prop, mcp).status_code == 200
    assert (root / "tail.tex").read_bytes() == b"one\nthree"


def test_mixed_eol_file_refused(client, thesis, root, mcp) -> None:
    raw = b"a\r\nb\nc\n"
    (root / "mixed.tex").write_bytes(raw)
    r = propose(
        client, thesis["id"], mcp, path="mixed.tex", base=sha(raw),
        diff=udiff("a\nb\nc\n", "a\nB\nc\n", "mixed.tex"),
    )  # fmt: skip
    assert_problem(r, 422, "PATCH_EOL_MIXED")


# --- crash recovery ------------------------------------------------------------------------


def test_restart_reconciles_applying_rows(settings, client, thesis, root, mcp, human) -> None:
    pid = thesis["id"]
    files = {}
    props = {}
    for name in ("done", "base", "other"):
        path = root / f"{name}.tex"
        path.write_bytes(BASE.encode())
        files[name] = path
        props[name] = approved(
            client, pid, mcp, human, key=name, path=f"{name}.tex",
            diff=udiff(BASE, EDITED, f"{name}.tex"),
        )  # fmt: skip
        set_row(client, props[name]["id"], status="applying", result_hash=sha(EDITED.encode()))
    files["done"].write_bytes(EDITED.encode())  # rename happened before the crash
    files["other"].write_bytes(b"something else\n")  # changed by someone else

    with TestClient(create_app(settings)) as restarted:
        status = {
            name: restarted.get(purl(pid, f"proposals/{p['id']}"), headers=human).json()["status"]
            for name, p in props.items()
        }
        events = bus_events(restarted, pid)
    assert status == {"done": "applied", "base": "interrupted", "other": "interrupted"}
    # never re-run: the file left at the base stays at the base
    assert files["base"].read_bytes() == BASE.encode()
    assert any(e["type"] == "document.changed" and e["data"]["path"] == "done.tex" for e in events)
    rows = [r for r in audit_rows(client, pid) if r["action"] == "proposal.reconcile"]
    assert len(rows) == 3


# --- parser / digest units ------------------------------------------------------------------


def test_parser_accepts_git_headers_quoted_names_and_multiple_hunks() -> None:
    from latex_api.domain.proposals_diff import apply_patch, parse_unified_diff

    old = "".join(f"l{i}\n" for i in range(1, 21))
    new = "top\n" + old.replace("l5\n", "five\n").replace("l18\n", "")
    diff = udiff(old, new, "café.tex").replace("--- a/café.tex", '--- "a/caf\\303\\251.tex"')
    text = 'diff --git "a/caf\\303\\251.tex" "b/caf\\303\\251.tex"\nindex 0a1b2c3..4d5e6f7 100644\n'
    parsed = parse_unified_diff(text + diff, "café.tex")
    assert len(parsed.hunks) == 2
    assert apply_patch(old, parsed) == new
    assert parsed.canonical().startswith("--- a/café.tex\n+++ b/café.tex\n@@ -1,")
    # canonical form round-trips to itself
    again = parse_unified_diff(parsed.canonical(), "café.tex")
    assert again.canonical() == parsed.canonical()


def test_parser_strictness_units() -> None:
    from latex_api.domain.errors import DomainError
    from latex_api.domain.proposals_diff import apply_patch, parse_unified_diff

    head = "--- a/f.tex\n+++ b/f.tex\n"
    # insertion at the very beginning of an empty file
    assert apply_patch("", parse_unified_diff(head + "@@ -0,0 +1 @@\n+x\n", "f.tex")) == "x\n"
    bad = [
        head + "@@ -1 +1 @@\n-a\n+b\n@@ -1 +1 @@\n-a\n+b\n",  # overlapping hunks
        head + "@@ -1 +1 @@\n-a\n\\ No newline at end of file\n-b\n+c\n",  # line after EOF
        head + "@@ -1 +1 @@\n\\ No newline at end of file\n-a\n+b\n",  # misplaced marker
        head + "@@ -1 +1 @@\n-a\n+b\n+c\n",  # longer than the header says
        head + "@@ -1 +1 @@\n-a\n+b\ngarbage\n",
        "Index: f.tex\n" + head + "@@ -1 +1 @@\n-a\n+b\n",  # unknown preamble
        "diff --git a/g.tex b/g.tex\n" + head + "@@ -1 +1 @@\n-a\n+b\n",
    ]
    for diff in bad:
        with pytest.raises(DomainError):
            parse_unified_diff(diff, "f.tex")
    # a new-side "no newline" line in the middle of the file would join lines
    mid = parse_unified_diff(head + "@@ -1 +1 @@\n-a\n+b\n\\ No newline at end of file\n", "f.tex")
    with pytest.raises(DomainError):
        apply_patch("a\nz\n", mid)


def test_digest_canonical_encoding_vector() -> None:
    import hashlib

    pid, path, base, diff = "p", "f.tex", "0" * 64, "--- a/f.tex\n"
    blob = b"latexws-patch-v1\x00"
    for field in (pid, path, base, diff):
        raw = field.encode()
        blob += len(raw).to_bytes(8, "big") + raw
    assert proposal_digest(pid, path, base, diff) == hashlib.sha256(blob).hexdigest()
    # length prefixes: moving bytes between fields changes the digest
    assert proposal_digest("pf", ".tex", base, diff) != proposal_digest(pid, path, base, diff)


def test_openapi_operation_ids_for_proposals() -> None:
    from latex_api.openapi import build_schema

    schema = build_schema()
    ops = {op["operationId"] for path in schema["paths"].values() for op in path.values()}
    assert {
        "listProposals",
        "createProposal",
        "getProposal",
        "approveProposal",
        "rejectProposal",
        "applyProposal",
        "listActivity",
    } <= ops
