"""ADR-0017 and ADR-0018: annotations of PDFs, and reviews, evidence and gaps of a project."""

from __future__ import annotations

import pytest
from api_helpers import CLI, assert_problem, mcp

JSON = {**CLI, "Content-Type": "application/json"}
LIB = "/api/v1/library"


def agent() -> dict[str, str]:
    return {**mcp(), "Content-Type": "application/json"}


@pytest.fixture
def reference(client) -> dict:
    bibtex = "@article{doe2024, title = {A}, year = 2024}"
    return client.post(f"{LIB}/references", json={"bibtex": bibtex}, headers=JSON).json()


@pytest.fixture
def findings(client, projects_root) -> str:
    (projects_root / "paper").mkdir()
    (projects_root / "paper" / "main.tex").write_text("x", encoding="utf-8")
    body = {"rootRelativePath": "paper", "displayName": "Paper"}
    r = client.post("/api/v1/projects", json=body, headers=JSON)
    assert r.status_code == 201, r.text
    return f"/api/v1/projects/{r.json()['id']}/research/findings"


def _evidence(client, url: str, **changes):
    body = {
        "citekey": "doe2024",
        "kind": "source",
        "dimension": "Latency",
        "statement": "It takes 3 ms",
        "quote": "a latency of 3 ms",
        "locator": "p. 4",
        **changes,
    }
    return client.post(f"{url}/evidence", json=body, headers=agent())


def _decide(client, url: str, finding: dict, status: str, headers=JSON):
    return client.put(f"{url}/{finding['id']}/decision", json={"status": status}, headers=headers)


def test_annotations_belong_to_the_reference(client, reference) -> None:
    url = f"{LIB}/references/{reference['id']}/annotations"
    body = {"page": 3, "quote": "a latency", "prefix": "with ", "suffix": " of", "color": "green"}
    created = client.post(url, json=body, headers=JSON)
    assert created.status_code == 201, created.text
    page = client.post(url, json={"page": 1}, headers=JSON).json()
    one = f"{LIB}/annotations/{created.json()['id']}"
    r = client.patch(one, json={"comment": "Compare", "page": 4}, headers=JSON)
    assert (r.json()["comment"], r.json()["page"], r.json()["color"]) == ("Compare", 4, "green")
    # An import that replaces the entry keeps them.
    bibtex = {"bibtex": "@book{doe2025, title = {B}}"}
    client.put(f"{LIB}/references/{reference['id']}", json=bibtex, headers=JSON)
    items = client.get(url, headers=CLI).json()["items"]
    assert [a["id"] for a in items] == [page["id"], created.json()["id"]]

    assert_problem(client.post(url, json=body, headers=agent()), 403, "HUMAN_REQUIRED")
    assert_problem(client.delete(one, headers=agent()), 403, "HUMAN_REQUIRED")
    assert client.delete(one, headers=JSON).status_code == 204
    assert_problem(client.delete(one, headers=JSON), 404, "ANNOTATION_NOT_FOUND")
    client.delete(f"{LIB}/references/{reference['id']}", headers=JSON)
    assert_problem(client.get(url, headers=CLI), 404, "REFERENCE_NOT_FOUND")


def test_an_agent_proposes_and_a_person_decides(client, reference, findings) -> None:
    review = {"citekey": "DOE2024", "coverage": "abstract", "summary": "S", "sections": {}}
    review["sections"] = {"method": "CNN"}
    r = client.post(f"{findings}/reviews", json=review, headers=agent())
    assert r.status_code == 200, r.text
    first = r.json()
    assert (first["kind"], first["status"], first["citekey"]) == ("review", "pending", "doe2024")
    assert (first["coverage"], first["sections"]) == ("abstract", {"method": "CNN"})
    assert_problem(_decide(client, findings, first, "accepted", agent()), 403, "HUMAN_REQUIRED")

    rejected = _decide(client, findings, first, "rejected").json()
    assert rejected["status"] == "rejected" and rejected["decidedAt"]
    # Proposing the same again does not bring it back.
    again = client.post(f"{findings}/reviews", json=review, headers=agent()).json()
    assert (again["id"], again["status"]) == (first["id"], "rejected")
    assert _decide(client, findings, first, "pending").json().get("decidedAt") is None
    assert len(client.get(findings, headers=CLI).json()["items"]) == 1


def test_what_the_source_says_needs_its_words(client, reference, findings) -> None:
    r = _evidence(client, findings, quote="  ")
    assert_problem(r, 422, "EVIDENCE_WITHOUT_SOURCE")
    assert_problem(_evidence(client, findings, locator=""), 422, "EVIDENCE_WITHOUT_SOURCE")
    r = _evidence(client, findings, kind="hypothesis", quote="", locator="")
    assert r.json()["kind"] == "hypothesis"
    assert_problem(_evidence(client, findings, citekey="nobody"), 404, "REFERENCE_NOT_FOUND")


def test_a_gap_is_accepted_only_after_trying_to_refute_it(client, reference, findings) -> None:
    evidence = _evidence(client, findings).json()

    def gap(**extra) -> dict:
        body = {"statement": "Nobody measures energy", "evidenceIds": [evidence["id"]], **extra}
        r = client.post(f"{findings}/gaps", json=body, headers=agent())
        assert r.status_code == 200, r.text
        return r.json()

    assert_problem(_decide(client, findings, gap(), "accepted"), 409, "GAP_UNTESTED")
    tested = gap(counterSearch="energy AND tinyml: 0 of 40")
    assert tested["evidenceIds"] == [evidence["id"]]
    assert_problem(_decide(client, findings, tested, "accepted"), 409, "GAP_EVIDENCE_PENDING")
    _decide(client, findings, evidence, "accepted")
    assert _decide(client, findings, tested, "accepted").json()["status"] == "accepted"
    body = {"statement": "x", "evidenceIds": [tested["id"]]}
    r = client.post(f"{findings}/gaps", json=body, headers=agent())
    assert_problem(r, 422, "GAP_EVIDENCE_INVALID")

    # Deleting the reference takes its evidence and leaves the gap without it.
    client.delete(f"{LIB}/references/{reference['id']}", headers=JSON)
    left = client.get(findings, headers=CLI).json()["items"]
    assert [(f["kind"], f["evidenceIds"]) for f in left] == [("gap", []), ("gap", [])]


def test_the_summary_counts_what_waits_in_each_project(client, reference, findings) -> None:
    url = "/api/v1/research/summary"
    assert client.get(url, headers=CLI).json() == {"items": []}
    project = findings.split("/")[4]
    session = {
        "name": "S",
        "objective": "O",
        "databases": ["Scopus"],
        "idempotencyKey": "summary-1",
    }
    r = client.post(f"/api/v1/projects/{project}/research/sessions", json=session, headers=agent())
    assert r.is_success, r.text
    only_session = {"projectId": project, "findings": 0, "pending": 0, "sessions": 1}
    assert client.get(url, headers=CLI).json()["items"] == [only_session]
    first = _evidence(client, findings).json()
    _evidence(client, findings, statement="It takes 4 ms")
    _decide(client, findings, first, "accepted")
    assert client.get(url, headers=CLI).json()["items"] == [
        {"projectId": project, "findings": 2, "pending": 1, "sessions": 1}
    ]
