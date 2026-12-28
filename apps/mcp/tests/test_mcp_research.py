"""The research flow of an agent through MCP (ADR-0013), against the real API."""

from __future__ import annotations

from latexws_client import LatexwsClient
from mcp_support import LiveApi, call, connect

BIB = "@article{doe2020some, author = {Doe, Jane}, title = {Some Title}, doi = {10.1/some}}"


async def test_search_propose_review_and_resume(
    live_api: LiveApi, thesis, human: LatexwsClient
) -> None:
    pid = thesis["id"]
    async with connect(live_api, pid, research=True, library_proposals=True) as client:
        started = await call(
            client, "create_research_session", idempotency_key="session-1", name="Background",
            databases=["Scopus"],
        )  # fmt: skip
        session = started["data"]["id"]
        query = await call(
            client, "record_search_query", session_id=session, idempotency_key="query-001",
            database="Scopus", query="TITLE(some)", platform_total=80, examined=10,
        )  # fmt: skip
        proposal = {
            "idempotency_key": "import-001",
            "session_id": session,
            "query_id": query["data"]["id"],
            "items": [{"bibtex": BIB, "source": {"database": "Scopus"}}],
        }
        first = await call(client, "propose_reference_import", **proposal)
        assert first["data"]["candidates"] == 1 and "NOT modified" in first["data"]["next"]
        assert human.list_references().total == 0

    [waiting] = human.list_reference_proposals("pending").items
    assert waiting.session_name == "Background"

    # Another process, with another client id, resumes: nothing is searched or proposed twice.
    async with connect(live_api, pid, research=True, library_proposals=True) as client:
        assert (await call(client, "list_research_sessions"))["data"]["total"] == 1
        seen = await call(client, "get_research_session", session_id=session)
        assert [q["query"] for q in seen["data"]["items"]] == ["TITLE(some)"]
        again = await call(client, "propose_reference_import", **proposal)
        assert again["data"]["id"] == first["data"]["id"]
        found = await call(client, "list_research_candidates", session_id=session)
        assert [c["status"] for c in found["data"]["items"]] == ["pending"]
        batch = await call(client, "get_import_proposal", import_id=first["data"]["id"])
        assert batch["data"]["status"] == "pending"
        done = await call(client, "complete_research_session", session_id=session, notes="Done")
        assert done["data"]["status"] == "completed"
        late = {**proposal, "idempotency_key": "import-002"}
        env = await call(client, "propose_reference_import", **late)
        assert env["error"]["code"] == "RESEARCH_SESSION_CLOSED"
        missing = await call(client, "get_reference", citekey="doe2020some")
        assert missing["error"]["code"] == "REFERENCE_NOT_FOUND"


async def test_bad_items_never_reach_the_inbox(live_api: LiveApi, thesis, human) -> None:
    async with connect(live_api, thesis["id"], library_proposals=True) as client:
        source = {"database": "Scopus", "url": "https://x.org/a?token=1"}
        items = [{"bibtex": BIB, "source": source}]
        env = await call(
            client, "propose_reference_import", idempotency_key="import-001", items=items
        )
        assert env["data"]["invalid"] == 1
        unknown = [{"bibtex": BIB, "source": {"database": "Scopus"}, "path": "/etc/passwd"}]
        env = await call(
            client, "propose_reference_import", idempotency_key="import-002", items=unknown
        )
        assert env["status"] == "error" and env["error"]["category"] == "validation"
    assert human.list_reference_proposals().items == []
