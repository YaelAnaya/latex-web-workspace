"""ADR-0011: an agent proposes references; only a person puts them in the library."""

from __future__ import annotations

import pytest
from api_helpers import CLI, assert_problem, mcp

JSON = {**CLI, "Content-Type": "application/json"}
URL = "/api/v1/library/proposals"
HE = (
    "@inproceedings{he2016deep, author = {He, Kaiming}, title = {Deep Residual Learning}, "
    "year = {2016}, doi = {10.1109/CVPR.2016.90}}"
)
NO_DOI = "@article{doe2020some, author = {Doe, Jane}, title = {Some Title}, year = {2020}}"


@pytest.fixture
def agent() -> dict[str, str]:
    return {**mcp(), "Content-Type": "application/json"}


def _propose(client, headers, *bibtex: str) -> list[dict]:
    items = [{"bibtex": b, "sources": ["scopus"], "note": "cited by the draft"} for b in bibtex]
    r = client.post(URL, json={"items": items}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()["items"]


def _library(client) -> list[dict]:
    return client.get("/api/v1/library/references", headers=CLI).json()["items"]


def test_a_person_accepts_what_an_agent_proposed(client, agent) -> None:
    [item] = _propose(client, agent, HE)
    assert item["outcome"] == "proposed" and _library(client) == []
    accept = f"{URL}/{item['proposalId']}/accept"

    assert_problem(client.post(accept, headers=agent), 403, "HUMAN_REQUIRED")
    reject = f"{URL}/{item['proposalId']}/reject"
    assert_problem(client.post(reject, headers=agent), 403, "HUMAN_REQUIRED")
    assert _library(client) == []

    r = client.post(accept, headers=JSON)
    assert r.status_code == 200, r.text
    [reference] = _library(client)
    assert r.json()["status"] == "accepted" and r.json()["referenceId"] == reference["id"]
    assert reference["citekey"] == "he2016deep" and reference["doi"] == "10.1109/cvpr.2016.90"
    assert_problem(client.post(accept, headers=JSON), 409, "REFERENCE_PROPOSAL_DECIDED")
    # The agent reads the outcome.
    [seen] = client.get(URL, params={"status": "accepted"}, headers=agent).json()["items"]
    assert seen["id"] == item["proposalId"]


@pytest.mark.parametrize("bibtex", [HE, NO_DOI])
def test_the_same_article_is_not_proposed_twice(client, agent, bibtex) -> None:
    first, second = _propose(client, agent, bibtex, bibtex)
    assert (first["outcome"], second["outcome"]) == ("proposed", "already_pending")
    r = client.post(f"{URL}/{first['proposalId']}/reject", headers=JSON)
    assert r.json()["status"] == "rejected"
    assert _propose(client, agent, bibtex)[0]["outcome"] == "rejected_before"


def test_articles_of_the_library_and_taken_keys(client, agent) -> None:
    r = client.post("/api/v1/library/references", json={"bibtex": HE}, headers=JSON)
    known = _propose(client, agent, HE.replace("he2016deep", "other"))[0]
    assert (known["outcome"], known["referenceId"]) == ("in_library", r.json()["id"])
    # Another article under a taken key gets the next free one.
    other = "@article{he2016deep, title = {Something Else}, doi = {10.1/else}}"
    [item] = _propose(client, agent, other)
    accepted = client.post(f"{URL}/{item['proposalId']}/accept", headers=JSON).json()
    assert accepted["citekey"] == "he2016deepb"


def test_registered_while_pending_is_a_conflict(client, agent) -> None:
    [item] = _propose(client, agent, HE)
    r = client.post("/api/v1/library/references", json={"bibtex": HE}, headers=JSON)
    problem = client.post(f"{URL}/{item['proposalId']}/accept", headers=JSON)
    body = assert_problem(problem, 409, "REFERENCE_ALREADY_REGISTERED")
    assert body["existingId"] == r.json()["id"]


def test_an_agent_sees_only_its_own_and_bad_input_stores_nothing(client, agent) -> None:
    _propose(client, JSON, HE)
    assert client.get(URL, headers=agent).json()["items"] == []
    items = [{"bibtex": NO_DOI, "sources": ["ieee"]}, {"bibtex": "nope", "sources": ["ieee"]}]
    r = client.post(URL, json={"items": items}, headers=agent)
    assert_problem(r, 422, "REFERENCE_BIBTEX_INVALID")
    bad_url = {"bibtex": NO_DOI, "sources": ["ieee"], "sourceUrl": "javascript:alert(1)"}
    assert client.post(URL, json={"items": [bad_url]}, headers=agent).status_code == 422
    assert len(client.get(URL, headers=CLI).json()["items"]) == 1
