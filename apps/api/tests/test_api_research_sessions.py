"""ADR-0013: research sessions, imports proposed for a project and their review."""

from __future__ import annotations

import pytest
from api_helpers import CLI, assert_problem, mcp

JSON = {**CLI, "Content-Type": "application/json"}
TRAY = "/api/v1/library/proposals"
HE = (
    "@inproceedings{he2016deep, author = {He, Kaiming}, title = {Deep Residual Learning}, "
    "year = {2016}, doi = {10.1109/CVPR.2016.90}}"
)
PREPRINT = (
    "@misc{he2015deep, author = {He, Kaiming}, title = {Deep residual learning}, "
    "year = {2015}, doi = {10.48550/arXiv.1512.03385}}"
)
DOE = "@article{doe2020some, author = {Doe, Jane}, title = {Some Title}, year = {2020}}"


def agent() -> dict[str, str]:
    """A new agent process each time, as when Claude Code restarts."""
    return {**mcp(), "Content-Type": "application/json"}


@pytest.fixture
def project(client, projects_root) -> dict:
    (projects_root / "paper").mkdir()
    (projects_root / "paper" / "main.tex").write_text(
        "\\documentclass{article}\n\\begin{document}\n\\cite{he2016deep}\n"
        "\\bibliography{pliego}\n\\end{document}\n"
    )
    r = client.post("/api/v1/projects", json={"rootRelativePath": "paper"}, headers=JSON)
    assert r.status_code == 201, r.text
    return r.json()


@pytest.fixture
def base(project) -> str:
    return f"/api/v1/projects/{project['id']}/research"


def _item(bibtex: str, **extra) -> dict:
    return {"bibtex": bibtex, "source": {"database": "IEEE Xplore"}, **extra}


def _import(client, base: str, key: str, *items: dict, **extra) -> dict:
    body = {"idempotencyKey": key, "items": list(items), **extra}
    r = client.post(f"{base}/imports", json=body, headers=agent())
    assert r.status_code == 201, r.text
    return r.json()


def _session(client, base: str, key: str = "session-1", **extra) -> dict:
    body = {"idempotencyKey": key, "name": "State of the art", **extra}
    r = client.post(f"{base}/sessions", json=body, headers=agent())
    assert r.status_code == 201, r.text
    return r.json()


def _library(client) -> list[dict]:
    return client.get("/api/v1/library/references", headers=CLI).json()["items"]


def test_a_search_is_recorded_and_resumed_by_another_process(client, base) -> None:
    session = _session(client, base, databases=["Scopus"], yearFrom=2018)
    assert session["status"] == "running"
    assert _session(client, base, databases=["Scopus"], yearFrom=2018)["id"] == session["id"]
    changed = {"idempotencyKey": "session-1", "name": "Another"}
    r = client.post(f"{base}/sessions", json=changed, headers=agent())
    assert_problem(r, 409, "IDEMPOTENCY_KEY_REUSED")

    url = f"{base}/sessions/{session['id']}"
    query = {
        "idempotencyKey": "query-001",
        "database": "Scopus",
        "query": 'TITLE-ABS-KEY("residual learning")',
        "platformTotal": 1240,
        "examined": 25,
    }
    first = client.post(f"{url}/queries", json=query, headers=agent()).json()
    assert client.post(f"{url}/queries", json=query, headers=agent()).json() == first
    batch = _import(
        client, base, "import-001", _item(HE), _item(HE), sessionId=session["id"],
        queryId=first["id"],
    )  # fmt: skip
    assert (batch["candidates"], batch["known"]) == (1, 1)

    seen = client.get(url, headers=agent()).json()
    assert [q["query"] for q in seen["queries"]] == [query["query"]]
    assert seen["queries"][0]["platformTotal"] == 1240
    assert seen["counts"] == {
        "queries": 1, "examined": 25, "candidates": 1, "duplicates": 1,
        "pending": 1, "accepted": 0, "rejected": 0,
    }  # fmt: skip
    found = client.get(
        f"{base}/candidates", params={"sessionId": session["id"]}, headers=agent()
    ).json()["items"]
    assert [c["sessionName"] for c in found] == ["State of the art"]


def test_a_closed_session_takes_nothing_until_it_is_reopened(client, base) -> None:
    session = _session(client, base)
    url = f"{base}/sessions/{session['id']}"
    stale = client.patch(url, json={"notes": "x", "expectedRevision": 9}, headers=agent())
    assert assert_problem(stale, 409, "RESEARCH_SESSION_STALE")["currentRevision"] == 1
    done = client.patch(url, json={"status": "completed"}, headers=agent()).json()
    assert done["finishedAt"] and done["revision"] == 2
    query = {"idempotencyKey": "query-001", "database": "Scopus", "query": "x"}
    assert_problem(
        client.post(f"{url}/queries", json=query, headers=agent()), 409, "RESEARCH_SESSION_CLOSED"
    )
    body = {"idempotencyKey": "import-001", "items": [_item(HE)], "sessionId": session["id"]}
    r = client.post(f"{base}/imports", json=body, headers=agent())
    assert_problem(r, 409, "RESEARCH_SESSION_CLOSED")
    assert client.get(TRAY, headers=CLI).json()["items"] == []
    reopened = client.patch(url, json={"status": "running"}, headers=agent()).json()
    assert reopened["finishedAt"] is None
    assert client.post(f"{url}/queries", json=query, headers=agent()).status_code == 201


def test_retrying_an_import_adds_nothing_and_tells_the_decisions(client, base) -> None:
    items = (_item(HE, relevanceReason="Baseline", classification="background"), _item("nope"))
    batch = _import(client, base, "import-001", *items)
    assert [i["outcome"] for i in batch["items"]] == ["proposed", "invalid"]
    assert batch["items"][1]["error"] and batch["invalid"] == 1 and batch["status"] == "pending"
    assert _import(client, base, "import-001", *items) == batch
    body = {"idempotencyKey": "import-001", "items": [_item(DOE)]}
    r = client.post(f"{base}/imports", json=body, headers=agent())
    assert_problem(r, 409, "IDEMPOTENCY_KEY_REUSED")

    [waiting] = client.get(TRAY, headers=CLI).json()["items"]
    assert (waiting["note"], waiting["verification"]) == ("Baseline", "pending")
    r = client.post(f"{TRAY}/{waiting['id']}/reject", json={"reason": "Out of scope"}, headers=JSON)
    assert r.json()["decisionReason"] == "Out of scope"
    now = client.get(f"{base}/imports/{batch['id']}", headers=agent()).json()
    assert now["status"] == "resolved" and now["items"][0]["status"] == "rejected"


@pytest.mark.parametrize(
    "url",
    [
        "https://user:pw@example.org/a",
        "https://example.org/a?token=abc",
        "https://example.org/a;jsessionid=12",
        "https://example.org/a?sid=1",
    ],
)
def test_an_address_with_session_data_is_refused(client, base, url) -> None:
    item = {"bibtex": HE, "source": {"database": "Scopus", "url": url}}
    batch = _import(client, base, "import-001", item)
    assert batch["items"][0]["outcome"] == "invalid"
    assert "abc" not in batch["items"][0]["error"]
    assert client.get(TRAY, headers=CLI).json()["items"] == []


def test_accepting_uses_the_reference_in_the_project(client, base, projects_root) -> None:
    _import(client, base, "import-001", _item(HE), _item(DOE))
    ids = [p["id"] for p in client.get(TRAY, headers=CLI).json()["items"]]
    body = {"decision": "accept", "proposalIds": ids, "useInProject": True}
    assert_problem(
        client.post(f"{TRAY}/decisions", json=body, headers=agent()), 403, "HUMAN_REQUIRED"
    )
    assert _library(client) == []
    r = client.post(f"{TRAY}/decisions", json=body, headers=JSON)
    assert [d["status"] for d in r.json()["items"]] == ["accepted", "accepted"]
    generated = (projects_root / "paper" / "pliego.bib").read_text()
    assert "he2016deep" in generated and "doe2020some" in generated
    again = client.post(f"{TRAY}/decisions", json=body, headers=JSON).json()["items"]
    assert {d["code"] for d in again} == {"REFERENCE_PROPOSAL_DECIDED"}


def test_a_preprint_is_reviewed_and_never_merged_alone(client, base) -> None:
    r = client.post("/api/v1/library/references", json={"bibtex": PREPRINT}, headers=JSON)
    preprint = r.json()
    batch = _import(client, base, "import-001", _item(HE))
    assert batch["conflicts"] == 1 and batch["items"][0]["similarTo"] == "he2015deep"
    [waiting] = client.get(TRAY, headers=CLI).json()["items"]
    assert waiting["match"]["kind"] == "similar"
    # Not in a batch: it needs its own review.
    body = {"decision": "accept", "proposalIds": [waiting["id"]]}
    [left] = client.post(f"{TRAY}/decisions", json=body, headers=JSON).json()["items"]
    assert left["code"] == "REFERENCE_SIMILAR_REGISTERED" and len(_library(client)) == 1

    accept = f"{TRAY}/{waiting['id']}/accept"
    wrong = {"resolution": "replace", "referenceId": "someone-else"}
    assert_problem(client.post(accept, json=wrong, headers=JSON), 409, "REFERENCE_MATCH_CHANGED")
    choice = {"resolution": "replace", "referenceId": preprint["id"]}
    assert client.post(accept, json=choice, headers=JSON).status_code == 200
    [only] = _library(client)
    # The published version, under the key the projects already cite.
    assert (only["citekey"], only["doi"]) == ("he2015deep", "10.1109/cvpr.2016.90")


def test_linking_keeps_the_library_reference(client, base) -> None:
    _import(client, base, "import-001", _item(HE))
    r = client.post("/api/v1/library/references", json={"bibtex": HE}, headers=JSON)
    [waiting] = client.get(TRAY, headers=CLI).json()["items"]
    accept = f"{TRAY}/{waiting['id']}/accept"
    assert_problem(client.post(accept, headers=JSON), 409, "REFERENCE_ALREADY_REGISTERED")
    choice = {"resolution": "link", "referenceId": r.json()["id"], "useInProject": True}
    assert client.post(accept, json=choice, headers=JSON).json()["referenceId"] == r.json()["id"]
    [only] = _library(client)
    assert only["projectCount"] == 1


def test_a_person_corrects_an_entry_and_the_original_is_kept(client, base) -> None:
    _import(client, base, "import-001", _item(DOE), _item(HE))
    waiting = {p["citekey"]: p for p in client.get(TRAY, headers=CLI).json()["items"]}
    url = f"{TRAY}/{waiting['doe2020some']['id']}"
    fixed = DOE.replace("Some Title", "The Right Title")
    assert_problem(client.put(url, json={"bibtex": fixed}, headers=agent()), 403, "HUMAN_REQUIRED")
    r = client.put(url, json={"bibtex": fixed}, headers=JSON).json()
    assert (r["title"], r["originalBibtex"]) == ("The Right Title", DOE)
    r = client.put(url, json={"bibtex": HE}, headers=JSON)
    assert_problem(r, 409, "REFERENCE_PROPOSAL_DUPLICATE")


def test_a_session_of_another_project_is_not_found(client, base, projects_root) -> None:
    session = _session(client, base)
    (projects_root / "other").mkdir()
    (projects_root / "other" / "main.tex").write_text("x")
    body = {"rootRelativePath": "other"}
    other = client.post("/api/v1/projects", json=body, headers=JSON).json()["id"]
    url = f"/api/v1/projects/{other}/research"
    r = client.get(f"{url}/sessions/{session['id']}", headers=agent())
    assert_problem(r, 404, "RESEARCH_SESSION_NOT_FOUND")
    body = {"idempotencyKey": "import-001", "items": [_item(HE)], "sessionId": session["id"]}
    r = client.post(f"{url}/imports", json=body, headers=agent())
    assert_problem(r, 404, "RESEARCH_SESSION_NOT_FOUND")


def test_a_suggested_collection_is_used_only_if_the_person_agrees(client, base) -> None:
    made = client.post("/api/v1/library/collections", json={"name": "Edge"}, headers=JSON).json()
    missing = "00000000-0000-4000-8000-000000000000"
    batch = _import(
        client,
        base,
        "import-collections",
        _item(HE, collectionId=made["id"]),
        _item(
            "@article{doe2020some, title = {Some Title}, year = {2020}}", collectionId=made["id"]
        ),
        _item("@misc{other, title = {Other}}", collectionId=missing),
    )
    assert [i["outcome"] for i in batch["items"]] == ["proposed", "proposed", "invalid"]
    first, second = (i["proposalId"] for i in batch["items"][:2])
    tray = client.get("/api/v1/library/proposals", headers=CLI).json()["items"]
    assert {p["collectionName"] for p in tray} == {"Edge"}

    url = "/api/v1/library/proposals"
    r = client.post(f"{url}/{first}/accept", json={"useCollection": True}, headers=JSON)
    assert r.status_code == 200, r.text
    client.post(f"{url}/{second}/accept", headers=JSON)
    filed = {r["citekey"]: [c["name"] for c in r["collections"]] for r in _library(client)}
    assert sorted(filed.values()) == [[], ["Edge"]]

    # A deleted collection takes the suggestion with it, not the proposal.
    client.delete(f"/api/v1/library/collections/{made['id']}", headers=JSON)
    decided = client.get(url, headers=CLI).json()["items"]
    assert len(decided) == 2 and all(p.get("collectionId") is None for p in decided)
