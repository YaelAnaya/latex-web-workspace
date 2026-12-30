"""ADR-0018 through MCP: an agent proposes reviews, evidence and gaps; a person decides."""

from __future__ import annotations

from mcp_support import LiveApi, call, connect, http_json


async def test_findings_wait_for_a_person(live_api: LiveApi, thesis) -> None:
    bibtex = "@article{edge2024, title = {Edge}, year = 2024}"
    human = {"X-Latexws-Client": "cli"}
    created = http_json(
        live_api, "POST", "/library/references", json={"bibtex": bibtex}, headers=human
    )
    assert created.status_code == 201, created.text
    review = {"citekey": "edge2024", "coverage": "abstract", "summary": "A small network"}
    evidence = {
        "citekey": "edge2024",
        "kind": "source",
        "dimension": "Latency",
        "statement": "3 ms per frame",
        "quote": "runs in 3 ms",
        "locator": "p. 4",
    }
    async with connect(live_api, thesis["id"], research=True) as client:
        sent = await call(client, "propose_paper_review", review=review)
        assert sent["data"]["status"] == "pending" and "cannot decide" in sent["data"]["next"]
        first = (await call(client, "propose_evidence", evidence=evidence))["data"]
        again = await call(client, "propose_evidence", evidence=evidence)
        assert again["data"]["id"] == first["id"]
        bare = await call(client, "propose_evidence", evidence={**evidence, "quote": ""})
        assert bare["error"]["code"] == "EVIDENCE_WITHOUT_SOURCE"
        gap = {"statement": "No energy figures", "evidenceIds": [first["id"]]}
        assert (await call(client, "propose_research_gap", gap=gap))["status"] == "ok"

        found = (await call(client, "list_research_findings", kind="source", query="3 MS"))["data"]
        assert (found["total"], found["dimensions"]) == (1, ["Latency"])
        page = (await call(client, "list_research_findings", limit=2))["data"]
        assert (page["total"], len(page["items"]), page["nextOffset"]) == (3, 2, 2)
