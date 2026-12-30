"""ADR-0016: collections, tags, favourites and reading state of the library."""

from __future__ import annotations

import pytest
from api_helpers import CLI, assert_problem, mcp

JSON = {**CLI, "Content-Type": "application/json"}
LIB = "/api/v1/library"
MISSING = "00000000-0000-4000-8000-000000000000"


def _ref(client, key: str) -> dict:
    bibtex = f"@article{{{key}, title = {{About {key}}}, year = 2024}}"
    r = client.post(f"{LIB}/references", json={"bibtex": bibtex}, headers=JSON)
    assert r.status_code == 201, r.text
    return r.json()


def _collection(client, name: str, parent: str | None = None) -> dict:
    body = {"name": name, **({"parentId": parent} if parent else {})}
    r = client.post(f"{LIB}/collections", json=body, headers=JSON)
    assert r.status_code == 201, r.text
    return r.json()


def _tag(client, name: str, **extra) -> dict:
    r = client.post(f"{LIB}/tags", json={"name": name, **extra}, headers=JSON)
    assert r.status_code == 201, r.text
    return r.json()


def _organise(client, ids: list[str], **changes):
    body = {"referenceIds": ids, **changes}
    return client.post(f"{LIB}/references/batch/organize", json=body, headers=JSON)


def _get(client, reference_id: str) -> dict:
    return client.get(f"{LIB}/references/{reference_id}", headers=CLI).json()


def _counts(client) -> dict[str, int]:
    items = client.get(f"{LIB}/collections", headers=CLI).json()["items"]
    return {c["name"]: c["referenceCount"] for c in items}


def test_a_reference_is_filed_in_several_collections(client) -> None:
    a, b = _ref(client, "a2024"), _ref(client, "b2024")
    models = _collection(client, "Models")
    small = _collection(client, "Small", models["id"])
    r = _organise(client, [a["id"], b["id"]], addCollectionIds=[models["id"]])
    assert r.status_code == 200, r.text
    _organise(client, [a["id"]], addCollectionIds=[small["id"], models["id"]])  # again: no error
    assert [c["name"] for c in _get(client, a["id"])["collections"]] == ["Models", "Small"]
    assert _counts(client) == {"Models": 2, "Small": 1}

    # Deleting it takes its subcollections and leaves every reference.
    r = client.delete(f"{LIB}/collections/{models['id']}", headers=JSON)
    assert r.status_code == 204
    assert _counts(client) == {}
    assert _get(client, a["id"])["collections"] == []


def test_a_collection_never_ends_inside_itself(client) -> None:
    top = _collection(client, "Top")
    child = _collection(client, "Child", top["id"])
    leaf = _collection(client, "Leaf", child["id"])
    url = f"{LIB}/collections/{top['id']}"
    for parent in (top, child, leaf):
        r = client.patch(url, json={"parentId": parent["id"]}, headers=JSON)
        assert_problem(r, 409, "COLLECTION_CYCLE")
    # Renaming does not move it; null does.
    leaf_url = f"{LIB}/collections/{leaf['id']}"
    r = client.patch(leaf_url, json={"name": "  New   name "}, headers=JSON)
    assert (r.json()["name"], r.json()["parentId"]) == ("New name", child["id"])
    r = client.patch(leaf_url, json={"parentId": None}, headers=JSON)
    assert r.json().get("parentId") is None


def test_names_are_unique_where_they_are_seen(client) -> None:
    top = _collection(client, "Edge")
    _collection(client, "Edge", top["id"])  # another level
    r = client.post(f"{LIB}/collections", json={"name": "EDGE"}, headers=JSON)
    assert_problem(r, 409, "COLLECTION_EXISTS")
    ml = _tag(client, "ML", color="teal")
    r = client.post(f"{LIB}/tags", json={"name": " ml "}, headers=JSON)
    assert assert_problem(r, 409, "TAG_EXISTS")["existingId"] == ml["id"]
    r = client.patch(f"{LIB}/tags/{ml['id']}", json={"name": "ml"}, headers=JSON)
    assert (r.json()["name"], r.json()["color"]) == ("ml", "teal")
    r = client.post(f"{LIB}/tags", json={"name": "   "}, headers=JSON)
    assert_problem(r, 422, "NAME_INVALID")


def test_marks_and_tags_outlive_the_entry(client) -> None:
    ref = _ref(client, "a2024")
    fresh = _get(client, ref["id"])
    assert (fresh["favorite"], fresh["readingState"], fresh["tags"]) == (False, "unread", [])
    tag = _tag(client, "TinyML")
    _organise(client, [ref["id"]], favorite=True, addTagIds=[tag["id"]])
    _organise(client, [ref["id"]], readingState="reading")

    body = {"bibtex": "@book{a2024, title = {Other}}", "resolutions": {"a2024": "replace"}}
    assert client.post(f"{LIB}/import", json=body, headers=JSON).json()["replaced"] == 1
    after = _get(client, ref["id"])
    assert after["title"] == "Other"
    assert (after["favorite"], after["readingState"]) == (True, "reading")
    assert [t["name"] for t in after["tags"]] == ["TinyML"]
    # None of it is BibTeX.
    assert "TinyML" not in client.get(f"{LIB}/export", headers=CLI).text

    _organise(client, [ref["id"]], removeTagIds=[tag["id"]], favorite=False)
    after = _get(client, ref["id"])
    assert (after["favorite"], after["readingState"], after["tags"]) == (False, "reading", [])


@pytest.mark.parametrize(
    ("changes", "code"),
    [
        ({"addCollectionIds": [MISSING]}, "COLLECTION_NOT_FOUND"),
        ({"addTagIds": [MISSING]}, "TAG_NOT_FOUND"),
    ],
)
def test_an_unknown_id_changes_nothing(client, changes, code) -> None:
    ref = _ref(client, "a2024")
    assert_problem(_organise(client, [ref["id"]], favorite=True, **changes), 404, code)
    assert_problem(_organise(client, [ref["id"], MISSING], favorite=True), 404)
    assert _get(client, ref["id"])["favorite"] is False


def test_an_agent_reads_and_never_organises(client) -> None:
    agent = {**mcp(), "Content-Type": "application/json"}
    ref, top, tag = _ref(client, "a2024"), _collection(client, "Top"), _tag(client, "x")
    assert client.get(f"{LIB}/collections", headers=agent).json()["items"][0]["name"] == "Top"
    for method, path, body in (
        ("POST", "/collections", {"name": "n"}),
        ("PATCH", f"/collections/{top['id']}", {"name": "n"}),
        ("DELETE", f"/collections/{top['id']}", None),
        ("POST", "/tags", {"name": "n"}),
        ("PATCH", f"/tags/{tag['id']}", {"name": "n"}),
        ("DELETE", f"/tags/{tag['id']}", None),
        ("POST", "/references/batch/organize", {"referenceIds": [ref["id"]], "favorite": True}),
    ):
        r = client.request(method, LIB + path, json=body, headers=agent)
        assert_problem(r, 403, "HUMAN_REQUIRED")
