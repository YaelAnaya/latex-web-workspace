"""The structured record of a research: sessions, screening, reviews, evidence, gaps, citations,
checkpoints, exports and the preflight. Every command runs as a new process from an unrelated
directory, so what a test reads back is what a new session of Claude Code would find.
"""

from __future__ import annotations

import csv
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from latex_api.application.library_bibtex import parse_references
from latex_api.infrastructure.bibliography.parser import parse_bibtex

SCRIPTS = Path(__file__).resolve().parents[1] / "skills/academic-research/scripts"
SYSTEM_PYTHON = Path("/usr/bin/python3")
PYTHON = str(SYSTEM_PYTHON) if SYSTEM_PYTHON.exists() else sys.executable
SMITH = {
    "title": "Sample Study of Queues", "authors": "Smith, Ann; Li, Wei", "year": 2024,
    "doi": "10.1000/queues", "publication_type": "Journal article", "database": "Scopus",
    "journal_or_conference": "Journal of Samples", "relevance": "A",
    "verification_status": "verificado",
}  # fmt: skip
JONES = {**SMITH, "title": "Buffers Revisited", "authors": "Jones, Bo", "doi": "10.1000/buffers"}


@pytest.fixture(autouse=True)
def without_uv_frozen(monkeypatch: pytest.MonkeyPatch) -> None:
    """CI sets it for the lockfile of this repository; these scripts carry their own."""
    monkeypatch.delenv("UV_FROZEN", raising=False)


class Runner:
    def __init__(self, cwd: Path) -> None:
        self.cwd = cwd

    def raw(self, script: str, *args: object, data: object = None):
        stdin = None if data is None else json.dumps(data)
        return subprocess.run(  # noqa: S603
            [PYTHON, str(SCRIPTS / script), *map(str, args)], cwd=self.cwd,
            input=stdin if stdin is not None else "", capture_output=True, text=True, timeout=120,
            check=False,
        )  # fmt: skip

    def __call__(self, script: str, *args: object, data: object = None) -> dict:
        done = self.raw(script, *args, data=data)
        assert done.returncode == 0, done.stderr + done.stdout
        return json.loads(done.stdout)

    def refused(self, script: str, *args: object, data: object = None) -> str:
        done = self.raw(script, *args, data=data)
        assert done.returncode == 1, done.stdout
        return done.stderr


@pytest.fixture
def run(tmp_path: Path) -> Runner:
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    return Runner(elsewhere)


@pytest.fixture
def demo(run: Runner, tmp_path: Path) -> Path:
    run("records.py", "init", tmp_path / "root", "demo")
    run("records.py", "add", tmp_path / "root/demo", "-", data=[SMITH, JONES])
    return tmp_path / "root/demo"


SMITH_ID, JONES_ID = "smith2024sample", "jones2024buffers"


def session(run: Runner, demo: Path, name: str = "s1") -> None:
    data = {"name": name, "databases": ["Scopus", "IEEE Xplore"], "objective": "Colas"}
    run("research.py", "session", demo, "create", name, data=data)


def query(**change: object) -> dict:
    return {"key": "B001", "database": "Scopus", "query": "TITLE(queue)", "platform_total": 80,
            "examined": 10, **change}  # fmt: skip


# -- versions and exports ----------------------------------------------------------------------


def test_versions_are_linked_and_never_merged(run, demo):
    same = {**SMITH, "doi": "https://doi.org/10.1000/QUEUES", "database": "IEEE Xplore"}
    preprint = {**SMITH, "doi": "10.48550/arXiv.2401.1", "publication_type": "Preprint"}
    correction = {**SMITH, "title": "Correction to: Sample Study of Queues", "doi": "10.1000/c"}
    longer = {**SMITH, "title": "Sample Study of Queues (Extended Version)", "doi": "10.1000/e"}
    out = run("records.py", "add", demo, "-", "--session", "s1", "--query", "B002",
              data=[same, preprint, correction, longer])  # fmt: skip
    assert [d["kept"] for d in out["duplicates"]] == [SMITH_ID]
    assert [p["kind"] for p in out["possible_duplicates"]] == ["preprint", "correction", "extended"]
    [kept] = [
        c for c in run("research.py", "screen", demo, "list")["candidates"] if c["id"] == SMITH_ID
    ]
    assert kept["sources"] == "IEEE Xplore; Scopus"


def test_a_published_version_without_doi_is_not_a_duplicate_of_its_preprint(run, demo):
    item = {**JONES, "title": "New Idea", "doi": ""}
    arxiv = {**item, "url": "https://arxiv.org/abs/2401.00001"}
    out = run("records.py", "add", demo, "-", data=[arxiv, item])
    assert out["duplicates"] == [] and out["possible_duplicates"][0]["kind"] == "published"


BIB = r"""@article{Smith_2024, author = {Smith, Ann and Li, Wei}, title = {Sample Study of Queues},
 journal = {Journal of Samples}, year = 2024, doi = {10.1000/queues}}
@inproceedings{bad1, title = {Never closed, year = {2020}
@conference{perez, author = "P{\'e}rez, Jos{\'e} and Mu\~noz, Ana", title = "{NEW} R\&D " # "Work",
 booktitle = {Proc. Samples}, year = {2023}, pages = {1-8}, abstract = {Long text},
 url = {https://x.org/a?token=1}}
@article{nokeyfields, title {x}}
"""


def test_a_bibtex_export_is_read_in_spite_of_malformed_entries(run, demo, tmp_path):
    export = tmp_path / "scopus.bib"
    export.write_text(BIB, encoding="utf-8")
    out = run("exchange.py", "convert", demo, export, "--database", "Scopus")
    assert out["read"] == 2 and out["new"] == 1 and len(out["malformed"]) == 2
    first, second = out["items"]
    assert first["duplicate_of"] == SMITH_ID
    assert "url descartada" in second["notes"][0]
    assert (demo / "searches/scopus.bib").read_text(encoding="utf-8") == BIB
    added = run("records.py", "add", demo, out["candidates"], "--only", "2")
    assert added["added"] == ["perez2023new"]
    bib = (demo / "bibliography/import.bib").read_text(encoding="utf-8")
    assert "José Pérez" not in bib and "Pérez, José and Muñoz, Ana" in bib
    assert "Long text" not in bib and "NEW R\\&D Work" in bib
    # the same export again adds nothing
    again = run("exchange.py", "convert", demo, export)
    assert again["new"] == 0


def test_ris_and_csv_exports(run, demo, tmp_path):
    ris = tmp_path / "sd.ris"
    ris.write_text(
        "TY  - JOUR\nAU  - Doe, Jane\nAU  - Roe, Al\nTI  - Caches\nJO  - J. Samples\n"
        "PY  - 2022/01\n"
        "SP  - 10\nEP  - 20\nDO  - 10.1000/caches\nER  -\nTY  - JOUR\nTI  - Cut\n"
    )
    out = run("exchange.py", "convert", demo, ris)
    assert out["read"] == 1 and "ER" in out["malformed"][0]
    [item] = json.loads(Path(out["candidates"]).read_text())
    assert (item["authors"], item["year"], item["bib"]["pages"]) == (
        "Doe, Jane; Roe, Al",
        "2022",
        "10-20",
    )
    table = tmp_path / "springer.csv"
    table.write_text(
        "Item Title,Publication Title,Item DOI,Authors,Publication Year,URL,Content Type\n"
        "Heaps,Samples,10.1000/heaps,Jane DoeAl Roe,2021,https://link.example.org/a,Article\n"
    )
    out = run("exchange.py", "convert", demo, table)
    assert out["new"] == 1 and "SpringerLink" in out["malformed"][0]


def test_report_leaves_out_what_the_library_has_and_pliego_reads_the_rest(run, demo, tmp_path):
    library = tmp_path / "library.bib"
    library.write_text("@article{other, title={X}, doi={10.1000/QUEUES}, journal={J}, year={2024}}")
    out = run("exchange.py", "report", demo, "--library", library)
    assert out["ready"] == [JONES_ID] and out["in_library"] == {SMITH_ID: "other"}
    parsed = parse_references((demo / "exports/import.bib").read_text(), parse_bibtex)
    assert [r.citekey for r in parsed.references] == [JONES_ID] and parsed.warnings == []
    assert JONES_ID in (demo / "exports/import-report.md").read_text()


def test_check_reports_repeated_keys_and_dois(run, tmp_path):
    bib = tmp_path / "x.bib"
    entry = "@article{%s, author={A}, title={T}, journal={J}, year={2020}, doi={%s}}\n"
    bib.write_text(entry % ("a", "10.1000/x") + entry % ("A", "https://doi.org/10.1000/X"))
    done = run.raw("exchange.py", "check", bib)
    out = json.loads(done.stdout)
    assert done.returncode == 1
    assert out["duplicate_keys"] == ["A"] and out["duplicate_dois"][0]["keys"] == ["a", "A"]


# -- context and sessions ----------------------------------------------------------------------


def test_context_is_recovered_by_name_and_stays_bound_to_its_project(run, demo, tmp_path):
    config = tmp_path / "config.yaml"
    config.write_text(f"research:\n  root: {tmp_path}/root  # comment\nprojects:\n  far: {demo}\n")
    assert run("research.py", "locate", "Demo", "--config", config)["dir"] == str(demo)
    assert "No hay" in run.refused("research.py", "locate", "nope", "--config", config)
    data = {"title": "T", "objectives": ["O"], "databases": ["Scopus"], "pliego_project": "tesis"}
    assert run("research.py", "context", demo, "--set", data=data)["missing"] == []
    assert "vinculada" in run.refused(
        "research.py", "context", demo, "--set", data={"pliego_project": "otra"}
    )
    run("records.py", "init", tmp_path / "root", "second")
    assert run("research.py", "context", tmp_path / "root/second")["context"] == {}
    assert run("research.py", "context", demo)["context"]["pliego_project"] == "tesis"


def test_two_sessions_do_not_mix_and_no_query_is_repeated(run, demo):
    session(run, demo, "s1")
    session(run, demo, "s2")
    run("research.py", "session", demo, "query", "s1", data=query(selected=[SMITH_ID]))
    other = query(query="TITLE(buffer)", database="IEEE Xplore", platform_total=None, examined=3)
    run("research.py", "session", demo, "query", "s2", data=other)
    repeated = query(key="B009", query="title(QUEUE) ")
    assert "ya ejecutada" in run.refused(
        "research.py", "session", demo, "query", "s2", data=repeated
    )
    # retrying the same key updates it
    assert run("research.py", "session", demo, "query", "s1", data=query(examined=25))["updated"]
    s1, s2 = run("research.py", "session", demo, "list")["sessions"]
    assert (s1["queries"], s1["examined"], s1["platform_results"]) == (1, 25, 80)
    assert (s2["queries"], s2["examined"], s2["platform_results"]) == (1, 3, 0)
    text = Path(run("research.py", "session", demo, "export")["file"]).read_text()
    assert "Resultados que indicó el buscador: 80" in text and "no visto" in text


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        ({"examined": 81}, "superar"),
        ({"database": "Web of Science"}, "autorizadas"),
        ({"selected": ["ghost2020x"]}, "no están registradas"),
        ({"note": "https://a.org/x?session=1"}, "sesión"),
        ({"cookies": "x"}, "desconocidos"),
    ],
)
def test_a_query_that_is_not_true_is_refused(run, demo, change, reason):
    session(run, demo)
    assert reason in run.refused(
        "research.py", "session", demo, "query", "s1", data=query(**change)
    )
    assert run("research.py", "session", demo, "get", "s1")["queries"] == []


# -- screening ---------------------------------------------------------------------------------


def decision(**change: object) -> dict:
    return {"id": SMITH_ID, "decision": "incluido", "justification": "Colas", "criterion": "C1",
            "evidence_level": "abstract", "classification": "methodology", "question": "P1",
            **change}  # fmt: skip


def test_screening_is_justified_exported_and_nothing_is_deleted(run, demo):
    out = decision(id=JONES_ID, decision="excluido", justification="Otro tema",
                   classification="low_relevance")  # fmt: skip
    run("research.py", "screen", demo, "save", data=[decision(), out])
    assert JONES_ID not in (demo / "bibliography/import.bib").read_text()
    target = Path(run("research.py", "screen", demo, "export")["file"])
    first, second = csv.DictReader(target.open(encoding="utf-8"))
    assert (first["classification"], first["criterion"], first["relevance"]) == (
        "methodology",
        "C1",
        "C",
    )
    assert (second["decision"], second["justification"]) == ("excluido", "Otro tema")
    assert "criterion" in run.refused(
        "research.py", "screen", demo, "save", data=[decision(criterion="")]
    )
    assert run("records.py", "check", demo)["ok"]


# -- reviews, evidence, gaps -------------------------------------------------------------------


def review(**change: object) -> dict:
    return {
        "id": SMITH_ID, "access": "full-text", "pages_total": 4, "pages_read": "1-4",
        "reported": {"objective": {"value": "Medir | colas", "loc": "p. 1", "page": 1}},
        "results": [{"metric": "Latencia", "value": "12 ms", "conditions": "carga 50 %",
                     "loc": "p. 3, Tabla 1", "page": 3}],
        "extra": {"Reinicio": {"value": "No", "loc": "p. 2", "page": 2}},
        "assessment": {"relation": "Sirve de línea base"}, **change,
    }  # fmt: skip


def test_a_review_is_kept_and_upgraded_with_the_full_text(run, demo):
    first = {"id": SMITH_ID, "access": "abstract", "reported": {"objective": {"value": "Medir"}}}
    run("research.py", "review", demo, "save", data=first)
    assert [t["id"] for t in run("research.py", "review", demo, "list")["todo"]] == [
        SMITH_ID,
        JONES_ID,
    ]
    run("research.py", "review", demo, "save", data=review())
    saved = run("research.py", "review", demo, "get", SMITH_ID)
    assert saved["results"][0]["page"] == 3
    assert saved["reported"]["hypothesis"] == {"value": "No reportado"}
    text = (demo / f"reviews/{SMITH_ID}.md").read_text()
    assert "Medir \\| colas (p. 1)" in text and "Interpretación".lower() in text.lower()
    assert [t["id"] for t in run("research.py", "review", demo, "list")["todo"]] == [JONES_ID]
    assert "--replace" in run.refused("research.py", "review", demo, "save", data=first)


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        ({"pages_read": "1-3"}, "partial"),
        ({"id": "ghost2020x"}, "registrada"),
        ({"reported": {"objective": {"value": "x"}}}, "loc"),
        ({"reported": {"objective": {"value": "x", "loc": "p. 9", "page": 9}}}, "no existe"),
        ({"reported": {"tinyml": {"value": "x"}}}, "desconocidos"),
    ],
)
def test_a_review_that_cannot_be_located_is_refused(run, demo, change, reason):
    assert reason in run.refused("research.py", "review", demo, "save", data=review(**change))
    assert not (demo / f"reviews/{SMITH_ID}.md").exists()


def evidence(**change: object) -> dict:
    return {"reference": SMITH_ID, "claim": "La cola reduce la latencia a 12 ms", "page": 3,
            "synthesis": "Latencia de 12 ms con carga 50 %", "type": "supporting",
            "verification": "located", "topics": ["latencia"], **change}  # fmt: skip


def test_evidence_for_and_against_is_found_and_never_self_verified(run, demo):
    against = evidence(reference=JONES_ID, claim="La cola no reduce la latencia con ráfagas",
                       synthesis="Con ráfagas la latencia sube", type="contradictory")  # fmt: skip
    out = run("research.py", "evidence", demo, "save", data=[evidence(), against, evidence()])
    assert [e["existing"] for e in out["saved"]] == [False, False, True]
    listed = run("research.py", "evidence", demo, "list", "--reference", SMITH_ID)
    assert listed["total"] == 1 and listed["evidence"][0]["page"] == 3
    assert run("research.py", "evidence", demo, "list", "--topic", "Latencia")["total"] == 2
    claim = run("research.py", "evidence", demo, "claim", "la cola reduce la latencia")
    assert claim["verdict"] == "disputed"
    nothing = run("research.py", "evidence", demo, "claim", "el consumo de energía baja")
    assert nothing["verdict"] == "insufficient"
    assert not any(e["verified_by_researcher"] for e in claim["evidence"])
    refused = run.refused("research.py", "evidence", demo, "confirm", f"ev-{SMITH_ID}-01")
    assert "Solo el investigador" in refused
    for bad in ({"reference": "ghost2020x"}, {"page": None}, {"quote": "x" * 301},
                {"verified_by_researcher": True}):  # fmt: skip
        run.refused("research.py", "evidence", demo, "save", data=[evidence(**bad)])


def test_a_gap_needs_a_search_that_tried_to_refute_it(run, demo):
    session(run, demo)
    run("research.py", "evidence", demo, "save", data=[evidence()])
    gap = {
        "id": "bursts",
        "description": "Colas con ráfagas",
        "problem": "No se mide",
        "supporting": [f"ev-{SMITH_ID}-01"],
        "challenging": [],
        "related": [SMITH_ID],
    }
    assert run("research.py", "gap", demo, "save", data=gap)["status"] == "candidate"
    solid = {"id": "bursts", "status": "substantiated"}
    assert "refutes" in run.refused("research.py", "gap", demo, "save", data=solid)
    run("research.py", "session", demo, "query", "s1", data=query(refutes=True))
    solid["refutation_queries"] = ["s1/B001"]
    assert run("research.py", "gap", demo, "save", data=solid)["problem"] == "No se mide"
    bad = {**gap, "id": "other", "supporting": ["ev-ghost-01"]}
    assert "inexistentes" in run.refused("research.py", "gap", demo, "save", data=bad)
    table = Path(run("research.py", "gap", demo, "compare")["file"]).read_text()
    assert "bursts" in table and "substantiated" in table


def test_matrix_comes_from_the_reviews(run, demo):
    run("research.py", "review", demo, "save", data=review())
    out = run("research.py", "matrix", demo, "--columns", "objective,results,Reinicio")
    text = Path(out["file"]).read_text()
    assert f"[@{SMITH_ID}]" in text and "Latencia: 12 ms (p. 3, Tabla 1)" in text
    tex = Path(run("research.py", "matrix", demo, "--format", "tex")["file"]).read_text()
    assert f"\\cite{{{SMITH_ID}}}" in tex and "\\begin{longtable}" in tex
    assert "desconocidas" in run.refused("research.py", "matrix", demo, "--columns", "nope")


# -- citations ---------------------------------------------------------------------------------


def test_citations_are_checked_against_the_bibliography_and_the_evidence(run, demo, tmp_path):
    run("research.py", "evidence", demo, "save", data=[evidence()])
    tex = tmp_path / "chapter.tex"
    tex.write_text(
        "\\documentclass{article}\n\\begin{document}\n"
        f"La cola reduce la latencia a 12 ms \\parencite[p.~3]{{{SMITH_ID}}}.\n"
        f"La cola reduce la latencia a 99 ms \\cite{{{SMITH_ID}}}.\n"
        "Otro texto \\citep{ghost2020x}. % \\cite{commented}\n\n"
        "El sistema supera al 80\\,\\% de los demás.\n\\end{document}\n"
    )
    report = tmp_path / "report.md"
    done = run.raw("research.py", "cite", tex, "--bib", demo / "bibliography/import.bib",
                   "--research", demo, "--out", report)  # fmt: skip
    out = json.loads(done.stdout)
    assert done.returncode == 1
    assert out["errors"] == ["Clave citada que no existe: ghost2020x (chapter.tex:5)"]
    assert out["uncited_references"] == [JONES_ID]
    assert ["chapter.tex:4" in c and "99" in c for c in out["claims_to_review"]] == [True]
    assert len(out["claims_without_citation"]) == 1
    assert "no prueba" in report.read_text()


# -- checkpoints -------------------------------------------------------------------------------


def test_an_interrupted_research_resumes_without_repeating(run, demo):
    session(run, demo)
    run("research.py", "session", demo, "query", "s1", data=query(done=False, last_record="r10"))
    point = {
        "session": "s1",
        "platform": "Scopus",
        "query": "B001",
        "last_record": "r10",
        "processed": [SMITH_ID],
        "blocks": ["IEEE pide MFA"],
        "next": "B001, página 2",
    }
    run("research.py", "checkpoint", demo, "save", data=point)
    run("research.py", "session", demo, "update", "s1", data={"status": "interrupted"})
    back = run("research.py", "checkpoint", demo, "get")
    assert back["next"] == "B001, página 2" and back["checkpoint"]["last_record"] == "r10"
    assert back["also_pending"] == ["Continuar B001 de s1"] and back["do_not_repeat"] == []
    run("research.py", "session", demo, "update", "s1", data={"status": "running"})
    run("research.py", "session", demo, "query", "s1", data=query(done=True, examined=20))
    assert len(run("research.py", "checkpoint", demo, "get")["do_not_repeat"]) == 1
    for bad in ({"tab_id": 1}, {"next": ""}, {"pliego": {"token": "x"}}, {"processed": ["ghost"]}):
        run.refused("research.py", "checkpoint", demo, "save", data={**point, **bad})
    assert run("research.py", "checkpoint", demo, "get")["checkpoint"]["platform"] == "Scopus"


def test_a_failed_write_keeps_the_previous_checkpoint(run, demo):
    run("research.py", "checkpoint", demo, "save", data={"next": "uno"})
    (demo / "state").chmod(0o500)
    try:
        run.refused("research.py", "checkpoint", demo, "save", data={"next": "dos"})
    finally:
        (demo / "state").chmod(0o755)
    assert run("research.py", "checkpoint", demo, "get")["next"] == "uno"


def test_a_project_with_its_own_layout_keeps_its_files(run, demo, tmp_path):
    own = tmp_path / "own"
    (own / "literature").mkdir(parents=True)
    header = (demo / "screening.csv").read_text().splitlines()[0].split(",")[:17]
    (own / "literature/articles.csv").write_text(",".join(header) + "\n")
    run("records.py", "add", own, "-", data=[SMITH, JONES])
    out = decision(id=JONES_ID, decision="excluido", classification=None)
    run("research.py", "screen", own, "save", data=[out])
    [excluded] = run("research.py", "screen", own, "list", "--decision", "excluido")["candidates"]
    assert (excluded["id"], excluded["relevance"]) == (JONES_ID, "F")
    saved = run("research.py", "review", own, "save", data=review())
    assert saved["markdown"].endswith(f"analysis/reviews/{SMITH_ID}.md") and "plantilla" in str(
        saved
    )
    assert {p.name for p in own.iterdir()} == {"literature", "state"}


# -- PDF ---------------------------------------------------------------------------------------

needs_uv = pytest.mark.skipif(not shutil.which("uv"), reason="uv runs the PDF reader")


def write_pdf(path: Path, pages: list[str]) -> Path:
    objects = [
        b"<</Type/Catalog/Pages 2 0 R>>",
        b"",
        b"<</Type/Font/Subtype/Type1/BaseFont/Times-Roman>>",
    ]
    kids = []
    for text in pages:
        lines = b" ".join(b"(%s) Tj T*" % line.encode("latin-1") for line in text.split("\n"))
        stream = b"BT /F1 11 Tf 14 TL 60 740 Td " + lines + b" ET"
        objects.append(b"<</Length %d>>stream\n%s\nendstream" % (len(stream), stream))
        objects.append(b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents %d 0 R/Resources"
                       b"<</Font<</F1 3 0 R>>>>>>" % len(objects))  # fmt: skip
        kids.append(b"%d 0 R" % len(objects))
    objects[1] = b"<</Type/Pages/Kids[%s]/Count %d>>" % (b" ".join(kids), len(kids))
    out, offsets = b"%PDF-1.4\n", []
    for n, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += b"%d 0 obj%s endobj\n" % (n, body)
    table = b"".join(b"%010d 00000 n \n" % o for o in offsets)
    size, start = len(objects) + 1, len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % size + table
    out += b"trailer<</Size %d/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF" % (size, start)
    path.write_bytes(out)
    return path


ARTICLE = [
    "Sample Study of Queues\nAnn Smith, Wei Li\ndoi: 10.1000/queues\nAbstract\n"
    "We measure queues in a small system.\n1 Introduction\nQueues are every-\n"
    "where in the sample, a state-of-\nthe-art one.\n101",
    "2 Methodology\nThe latency was measured\nTable 1: Latency by load\n"
    "Load 50 gives 12 ms of delay\n"
    "Fig. 1. The system under test\nTable 1 shows the latency. The final sentence goes\n102",
    "on to the next page of this document.\nReferences\n[1] J. Doe, Caches, 2022.\n"
    "doi: 10.1000/caches\n"
    "[2] A. Roe, Heaps, 2021.\n103",
]


def pdf(run: Runner, *args: object) -> tuple[int, dict]:
    done = subprocess.run(  # noqa: S603
        ["uv", "run", "--quiet", "--script", str(SCRIPTS / "pdf.py"), *map(str, args)],  # noqa: S607
        cwd=run.cwd, capture_output=True, text=True, timeout=180, check=False,
    )  # fmt: skip
    assert done.stdout, done.stderr
    return done.returncode, json.loads(done.stdout)


@needs_uv
def test_a_pdf_is_read_by_page_and_its_fragments_are_located(run, tmp_path):
    path = write_pdf(tmp_path / "a.pdf", ARTICLE)
    before = path.read_bytes()
    info = pdf(run, "info", path)[1]
    assert (info["status"], info["pages"], info["doi"]) == ("ok", 3, "10.1000/queues")
    text = pdf(run, "text", path, "--pages", "2")[1]
    assert text["pages"][0]["printed"] == "102" and "12 ms" in text["pages"][0]["text"]
    assert text["complete"] is False
    assert pdf(run, "text", path)[1]["complete"] is True
    assert pdf(run, "search", path, "queues are everywhere")[1]["hits"][0]["page"] == 1
    assert pdf(run, "search", path, "state-of-the-art")[1]["total"] == 1
    across = pdf(run, "search", path, "final sentence goes 102 on to the next")[1]["hits"]
    assert [h["page"] for h in across] == [2]
    assert pdf(run, "search", path, "not in the paper")[1]["found"] is False
    outline = pdf(run, "outline", path)[1]
    assert [(c["label"], c["page"]) for c in outline["captions"]] == [("Table 1", 2), ("Fig. 1", 2)]
    assert "2 Methodology" in [s["title"] for s in outline["sections"]]
    refs = pdf(run, "references", path)[1]
    assert refs["total"] == 2 and refs["items"][0]["doi"] == "10.1000/caches"
    image = pdf(run, "render", path, "--pages", "2", "--out", tmp_path / "img")[1]["images"][0]
    assert Path(image).read_bytes().startswith(b"\x89PNG")
    assert path.read_bytes() == before


@needs_uv
def test_pdfs_that_cannot_be_trusted_are_reported(run, demo, tmp_path):
    papers = demo / "papers"
    write_pdf(papers / f"{SMITH_ID}.pdf", ARTICLE)
    write_pdf(papers / f"{JONES_ID}.pdf", ARTICLE)  # the wrong article
    write_pdf(papers / "stray.pdf", ["Nothing to see in this one, just a page of loose text"])
    write_pdf(papers / "blank.pdf", [""])
    (papers / "web.pdf").write_text("<html>Sign in</html>")
    (papers / "cut.pdf").write_bytes((papers / f"{SMITH_ID}.pdf").read_bytes()[:300])
    make = (
        "import sys; from PIL import Image; Image.new('RGB', (300, 400), 'white').save(sys.argv[1])"
    )
    subprocess.run(  # noqa: S603
        ["uv", "run", "--quiet", "--no-project", "--with", "pillow==13.0.0", "python", "-c", make,  # noqa: S607
         str(papers / "scan.pdf")], check=True, timeout=180,
    )  # fmt: skip
    run("records.py", "set", demo, SMITH_ID, "pages=1-12")
    found = {d["id"]: d for d in pdf(run, "batch", demo)[1]["documents"]}
    assert found[SMITH_ID]["problems"] == ["incompleto: 3 páginas de 12"]
    assert "no es el del registro" in found[JONES_ID]["problems"][0]
    assert found["stray"]["problems"] == ["no hay registro con este id"]
    assert found["scan"]["status"] == "scanned" and found["blank"]["status"] == "no-text"
    assert found["web"]["status"] == found["cut"]["status"] == "damaged"


# -- preflight ---------------------------------------------------------------------------------

SERVER = """import json, sys
tools = json.loads(sys.argv[1]); mode = sys.argv[2]
for line in sys.stdin:
    m = json.loads(line)
    if "id" not in m: continue
    if m["method"] == "tools/list": r = {"tools": [{"name": t} for t in tools]}
    elif m["method"] == "tools/call":
        off = {"status": "error", "error": {"code": "CONNECTION_FAILED"}}
        on = {"status": "ok", "data": {"displayName": "tesis"}}
        r = {"structuredContent": off if mode == "off" else on}
    else: r = {}
    print(json.dumps({"jsonrpc": "2.0", "id": m["id"], "result": r}), flush=True)
"""
READ = [
    "get_project",
    "list_files",
    "read_file",
    "get_bibliography",
    "search_library",
    "get_reference",
    "list_research_sessions",
    "get_research_session",
    "list_research_candidates",
    "get_import_proposal",
    "get_diagnostics",
    "get_build_logs",
]
WRITE = ["create_research_session", "record_search_query", "update_research_session",
         "complete_research_session", "propose_paper_review", "propose_evidence",
         "propose_research_gap", "propose_reference_import", "propose_patch", "get_proposal",
         "start_build"]  # fmt: skip


@pytest.fixture
def machine(run: Runner, tmp_path: Path):
    """A home with the skills installed and a fake Pliego server registered."""
    home = tmp_path / "home"
    home.mkdir()
    done = subprocess.run(  # noqa: S603
        [PYTHON, str(SCRIPTS.parents[2] / "install.py"), "--home", str(home)],
        capture_output=True, text=True, check=False,
    )  # fmt: skip
    assert done.returncode == 0, done.stderr
    config = home / ".config/pliego-research/config.yaml"
    config.write_text(config.read_text().replace("~/Documents", str(tmp_path / "docs")))
    (tmp_path / "docs").mkdir()
    fake = tmp_path / "latexws-mcp"
    fake.write_text(f"#!{sys.executable}\n{SERVER}")
    fake.chmod(0o755)

    def register(tools: list[str], mode: str = "on") -> None:
        args = [json.dumps(tools), mode, "--project", "tesis"]
        data = {"mcpServers": {"pliego-tesis": {"command": str(fake), "args": args}}}
        (home / ".claude.json").write_text(json.dumps(data))

    def doctor(*args: str) -> tuple[str, dict]:
        done = run.raw("doctor.py", "--home", home, *args)
        out = json.loads(done.stdout)
        assert (done.returncode == 1) == (out["status"] == "BLOCKED")
        return out["status"], {c["check"]: c for c in out["checks"]}

    return home, register, doctor


@needs_uv
def test_doctor_tells_ready_fallback_and_blocked(machine, tmp_path):
    home, register, doctor = machine
    register(READ + WRITE)
    status, found = doctor("--chrome", "connected")
    if found:  # this machine's own LaTeX is the only thing the fixture does not control
        assert set(found) <= {"LaTeX", "Biber"} and status == "READY_WITH_FALLBACK"
    else:
        assert status == "READY"
    assert not list((tmp_path / "docs").iterdir()), "the check leaves nothing behind"
    status, found = doctor()
    assert status == "READY_WITH_FALLBACK" and "/chrome" in found["Claude in Chrome"]["action"]
    register(READ + WRITE, "off")
    status, found = doctor("--chrome", "connected")
    assert status == "READY_WITH_FALLBACK" and found["Pliego"]["detail"] == "está apagado"
    register(READ)
    found = doctor("--chrome", "connected")[1]
    assert "Permiso --allow-library-proposals" in found
    register([t for t in READ if t != "get_bibliography"])
    status, found = doctor("--chrome", "connected")
    assert status == "BLOCKED"
    assert "get_bibliography" in found["Pliego MCP, herramientas"]["detail"]
    (home / ".claude.json").unlink()
    assert "Pliego MCP" in doctor("--chrome", "connected")[1]


@needs_uv
def test_doctor_finds_a_broken_installation(machine, tmp_path):
    home, register, doctor = machine
    register(READ + WRITE)
    config = home / ".config/pliego-research/config.yaml"
    good = config.read_text()
    config.write_text(good.replace("https://bibliotecas.uabc.mx/bases-de-datos/", ""))
    status, found = doctor("--chrome", "connected")
    assert status == "BLOCKED" and "catalog_url" in found["Configuración institucional"]["detail"]
    config.write_text(good)
    (tmp_path / "docs").chmod(0o500)
    try:
        status, found = doctor("--chrome", "connected")
    finally:
        (tmp_path / "docs").chmod(0o755)
    assert status == "BLOCKED" and "permiso" in found["Carpeta investigaciones nuevas"]["detail"]
    shutil.rmtree(home / ".claude/skills/paper-analysis")
    report = tmp_path / "report.md"
    status, found = doctor("--chrome", "connected", "--out", str(report))
    assert status == "BLOCKED" and "paper-analysis" in found["Skills globales"]["detail"]
    assert "BLOCKED" in report.read_text()


def test_doctor_runs_the_tex_tools_instead_of_looking_for_them(tmp_path):
    tools = tmp_path / "bin"
    tools.mkdir()
    for name, code in (("latexmk", 0), ("bibtex", 0), ("biber", 2)):
        (tools / name).write_text(f"#!/bin/sh\nexit {code}\n")
        (tools / name).chmod(0o755)
    code = (
        "import json, doctor; r = doctor.Report(); doctor.check_tex(r); print(json.dumps(r.checks))"
    )
    done = subprocess.run(  # noqa: S603
        [PYTHON, "-c", code], cwd=SCRIPTS, capture_output=True, text=True, check=True,
        env={"PATH": str(tools), "PYTHONDONTWRITEBYTECODE": "1"},
    )  # fmt: skip
    first, second = json.loads(done.stdout)
    assert (first["detail"], first["state"]) == ("latexmk, bibtex", "ok")
    assert (second["check"], second["state"]) == ("Biber", "fallback")
