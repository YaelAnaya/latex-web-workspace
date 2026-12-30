"""A whole research with fixtures: from the search record to a compiled, cited paragraph.

The real API, MCP server, build worker, TeX Live and research scripts. The publications are this
repository's fixtures, not scientific evidence. Chrome and the institution's login are not part of
it: they need a person.
"""

from __future__ import annotations

import asyncio
import difflib
import json
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from builds_helpers import HAVE_TEX, RealWorker
from latexws_client import LatexwsClient
from mcp_support import LiveApi, call, connect, http_json

SCRIPTS = (
    Path(__file__).resolve().parents[3]
    / "integrations/claude-code/skills/academic-research/scripts"
)
EXPORT = """@article{A1, author = {Doe, Jane and Pérez, Juan}, year = {2020}, volume = {7},
  title = {Métodos de prueba para editores}, journal = {Journal of Fixtures}, pages = {1--10},
  doi = {10.1000/fixture.1}}
@article{A2, author = {Doe, Jane}, title = {Otra copia}, journal = {Journal of Fixtures},
  year = {2020}, doi = {https://doi.org/10.1000/FIXTURE.1}}
@inproceedings{A3, author = {Roe, Ada}, title = {Editores en la práctica},
  booktitle = {Fixture Conference}, year = {2021}, doi = {10.1000/fixture.2}}
"""

pytestmark = pytest.mark.skipif(not HAVE_TEX, reason="real TeX Live is required")


@pytest.fixture
def real_worker(live_api: LiveApi, tmp_path: Path) -> Iterator[None]:
    settings = live_api.settings
    settings.requests_dir.mkdir(parents=True, exist_ok=True)
    worker = RealWorker(settings.requests_dir, settings.results_dir, tmp_path / "jobs")
    worker.start()
    yield
    worker.stop()


def script(name: str, *args: object, data: object = None) -> dict[str, Any]:
    done = subprocess.run(  # noqa: S603
        [sys.executable, str(SCRIPTS / name), *map(str, args)],
        input=json.dumps(data) if data is not None else "",
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert done.returncode == 0, done.stderr + done.stdout
    return json.loads(done.stdout)


async def test_from_the_search_to_the_compiled_protocol(
    live_api: LiveApi, thesis: dict[str, Any], human: LatexwsClient, real_worker: None, tmp_path
) -> None:
    pid, root = thesis["id"], tmp_path / "research"
    script("records.py", "init", root, "prueba")
    folder = root / "prueba"
    context = {"title": "Prueba", "pliego_project": "thesis", "databases": ["Fixtures"]}
    script("research.py", "context", folder, "--set", data=context)

    async with connect(live_api, pid, research=True, library_proposals=True) as client:
        project = await call(client, "get_project")
        assert project["data"]["displayName"] == context["pliego_project"]

        # search: the query is recorded here and in Pliego
        started = await call(
            client, "create_research_session", idempotency_key="prueba-s1", name="Prueba",
            databases=["Fixtures"],
        )  # fmt: skip
        remote = started["data"]["id"]
        local = {"name": "Prueba", "databases": ["Fixtures"], "pliego_session": remote}
        script("research.py", "session", folder, "create", "s1", data=local)
        recorded = await call(
            client, "record_search_query", session_id=remote, idempotency_key="prueba-b001",
            database="Fixtures", query="editores", platform_total=3, examined=3,
        )  # fmt: skip

        # references: one repeated DOI, two works
        export = tmp_path / "export.bib"
        export.write_text(EXPORT, encoding="utf-8")
        read = script("exchange.py", "convert", folder, export, "--database", "Fixtures")
        assert (read["read"], read["new"]) == (3, 2)
        done = script("records.py", "add", folder, read["candidates"], "--session", "s1")
        added = done["added"]
        assert len(added) == 2
        first, second = added
        decision = {
            "decision": "incluido",
            "justification": "Trata editores",
            "criterion": "C1",
            "evidence_level": "abstract",
            "classification": "direct_background",
        }
        decisions = [{"id": i, **decision} for i in added]
        script(
            "research.py",
            "screen",
            folder,
            "save",
            data=decisions,
        )
        query = {"key": "B001", "database": "Fixtures", "query": "editores", "platform_total": 3,
                 "examined": 3, "selected": added, "done": True}  # fmt: skip
        script("research.py", "session", folder, "query", "s1", data=query)

        # import: the agent proposes, the person accepts
        items = script("exchange.py", "proposal", folder)["items"]
        proposal = {"idempotency_key": "prueba-i001", "session_id": remote,
                    "query_id": recorded["data"]["id"], "items": items}  # fmt: skip
        sent = await call(client, "propose_reference_import", **proposal)
        assert (sent["data"]["candidates"], sent["data"]["invalid"]) == (2, 0)
        again = await call(client, "propose_reference_import", **proposal)
        assert again["data"]["id"] == sent["data"]["id"], "a retry adds nothing"

    # analysis, evidence, matrix and checkpoint
    place = {"loc": "p. 2, Tabla 1", "page": 2}
    review = {"id": first, "access": "full-text", "pages_total": 4, "pages_read": "1-4",
              "reported": {"objective": {"value": "Probar editores", **place}},
              "results": [{"metric": "Precisión", "value": "0.93", **place}]}  # fmt: skip
    script("research.py", "review", folder, "save", data=review)
    claim = "El método de prueba alcanza una precisión de 0.93"
    found = {"reference": first, "claim": claim, "synthesis": "Precisión 0.93", "page": 2,
             "type": "supporting", "verification": "located"}  # fmt: skip
    script("research.py", "evidence", folder, "save", data=[found])
    asked = script("research.py", "evidence", folder, "claim", claim)
    assert asked["verdict"] == "candidate-support"
    script("research.py", "matrix", folder, "--format", "tex", "--columns", "results")
    point = {"session": "s1", "query": "B001", "processed": added, "next": "Redactar",
             "pliego": {"session": remote, "import": sent["data"]["id"]}}  # fmt: skip
    script("research.py", "checkpoint", folder, "save", data=point)
    back = script("research.py", "checkpoint", folder, "get")
    assert back["next"] == "Redactar" and back["do_not_repeat"][0]["query"] == "editores"

    # the person accepts both references and uses them in the project
    waiting = human.list_reference_proposals("pending").items
    assert {p.citekey for p in waiting} == set(added)
    decision = {"decision": "accept", "proposalIds": [p.id for p in waiting], "useInProject": True}
    done = http_json(live_api, "POST", "/library/proposals/decisions", json=decision,
                     headers={"X-Latexws-Client": "cli"})  # fmt: skip
    assert [d["status"] for d in done.json()["items"]] == ["accepted"] * 2, done.text

    # a new process of the agent: everything is still there
    flags = {"propose": True, "apply": True, "build": True}
    async with connect(live_api, pid, **flags) as client:
        seen = await call(client, "list_research_candidates", session_id=remote)
        assert {c["status"] for c in seen["data"]["items"]} == {"accepted"}
        known = await call(client, "get_bibliography", query=first)
        assert [e["key"] for e in known["data"]["entries"]] == [first]

        # LaTeX: the person creates the new chapter, the agent proposes the rest as a diff
        chapter = (folder / "exports/comparison-matrix.tex").read_text(encoding="utf-8")
        draft = folder / "drafts/background.tex"
        draft.parent.mkdir()
        draft.write_text(
            f"\\section{{Antecedentes}}\n{claim} \\citep{{{first}}}. Véase también "
            f"\\citep{{{second}}}.\n\n{chapter}",
            encoding="utf-8",
        )
        bib = folder / "bibliography/import.bib"
        checked = script("research.py", "cite", draft, "--bib", bib, "--research", folder)
        assert checked["errors"] == [] and checked["claims_without_citation"] == []
        (thesis["root"] / "chapters/background.tex").write_text(draft.read_text(encoding="utf-8"))
        main = await call(client, "read_file", path="main.tex")
        old = main["data"]["text"]
        new = (
            old.replace("\\usepackage{booktabs}", "\\usepackage{booktabs,longtable,array}")
            .replace("{chapters/method}", "{chapters/method}\n\\input{chapters/background}")
            .replace("\\bibliography{refs}", "\\bibliography{refs,pliego}")
        )
        diff = "".join(
            difflib.unified_diff(
                old.splitlines(keepends=True), new.splitlines(keepends=True), "main.tex", "main.tex"
            )
        )
        patch = await call(
            client, "propose_patch", path="main.tex", base_hash=main["data"]["baseHash"],
            unified_diff=diff, idempotency_key="prueba-p001",
        )  # fmt: skip
        on_disk = thesis["root"] / "main.tex"
        assert "background" not in on_disk.read_text(encoding="utf-8")
        change = {"proposal_id": patch["data"]["id"], "patch_digest": patch["data"]["digest"]}
        early = await call(client, "apply_patch", **change)
        assert early["status"] == "error", "nothing is applied before the person approves"
        human.approve_proposal(
            pid,
            change["proposal_id"],
            digest=change["patch_digest"],
            base_hash=main["data"]["baseHash"],
        )
        await call(client, "apply_patch", **change)
        assert on_disk.read_text(encoding="utf-8") == new

        started = await call(client, "start_build", idempotency_key="prueba-b001")
        build_id = started["data"]["id"]
        for _ in range(600):
            build = (await call(client, "get_build", build_id=build_id))["data"]
            if build["status"] in ("succeeded", "failed", "canceled", "interrupted"):
                break
            await asyncio.sleep(0.2)
        assert build["status"] == "succeeded", build
        problems = (await call(client, "get_diagnostics", build_id=build_id))["data"]["items"]
        assert not [p for p in problems if "undefined" in p["message"].lower()], problems
        pdf = (await call(client, "get_pdf_metadata"))["data"]
        assert pdf["stale"] is False

    target = tmp_path / "protocol.pdf"
    human.download_pdf(pid, human.get_latest_artifact(pid).artifact.id, target)
    assert target.read_bytes().startswith(b"%PDF-")
