"""The Claude Code research skills: installer, record keeping and instructions.

No browser, network or institutional login is used: those are checked by hand (see the README).
The scripts run as subprocesses, with the Python of macOS when there is one.
"""

from __future__ import annotations

import csv
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

import pytest
from latex_api.application.library_bibtex import parse_references
from latex_api.infrastructure.bibliography.parser import parse_bibtex

ROOT = Path(__file__).resolve().parents[1]
SKILLS = ROOT / "skills"
NAMES = {
    "academic-research", "academic-search", "paper-analysis",
    "research-synthesis", "research-gap", "citation-verification", "research-doctor",
}  # fmt: skip
SYSTEM_PYTHON = Path("/usr/bin/python3")
PYTHON = str(SYSTEM_PYTHON) if SYSTEM_PYTHON.exists() else sys.executable
PAPER = {
    "title": "Towards R&D of 100% Tiny_Models: {A} Study",
    "authors": "Ana Muñoz; Li, Wei",
    "year": 2024,
    "doi": "https://doi.org/10.1000/ABC_1",
    "url": "https://example.org/a",
    "publication_type": "Conference paper",
    "journal_or_conference": "Proc. of Things & Co",
    "relevance": "A",
    "bib": {"pages": "1 - 8"},
}


def run(script: Path, *args: object, cwd: Path, stdin: str | None = None):
    return subprocess.run(  # noqa: S603
        [PYTHON, str(script), *map(str, args)],
        cwd=cwd, input=stdin, capture_output=True, text=True, timeout=60, check=False,
    )  # fmt: skip


@pytest.fixture
def home(tmp_path: Path) -> Path:
    folder = tmp_path / "home"
    folder.mkdir()
    return folder


@pytest.fixture
def install(home: Path, tmp_path: Path):
    def call(*args: str):
        return run(ROOT / "install.py", *args, "--home", home, cwd=tmp_path)

    return call


@pytest.fixture
def records(home: Path, install, tmp_path: Path):
    """The installed script, run from a directory that has nothing to do with it."""
    assert install().returncode == 0
    script = home / ".claude/skills/academic-research/scripts/records.py"
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()

    def call(*args: object, items: list | None = None):
        stdin = None if items is None else json.dumps(items)
        done = run(script, *args, cwd=elsewhere, stdin=stdin)
        assert not list(elsewhere.iterdir()), "nothing is written in the current directory"
        return done

    return call


@pytest.fixture
def research(records, tmp_path: Path) -> Path:
    assert records("init", tmp_path / "root", "demo", "--title", "Demo").returncode == 0
    return tmp_path / "root/demo"


def rows(path: Path) -> list[dict]:
    return list(csv.DictReader(path.open(encoding="utf-8", newline="")))


# -- installer ---------------------------------------------------------------------------------


def test_install_is_idempotent_and_leaves_other_skills_alone(install, home):
    other = home / ".claude/skills/mine/SKILL.md"
    other.parent.mkdir(parents=True)
    other.write_text("mine")
    assert install().returncode == 0
    assert {p.name for p in (home / ".claude/skills").iterdir()} == NAMES | {"mine"}
    assert "sin cambios" in install().stdout
    assert install("status").returncode == 0
    assert install("uninstall").returncode == 0
    assert [p.name for p in (home / ".claude/skills").iterdir()] == ["mine"]
    assert (home / ".config/pliego-research/config.yaml").exists()


def test_a_skill_of_the_user_with_the_same_name_blocks_everything(install, home):
    mine = home / ".claude/skills/paper-analysis/SKILL.md"
    mine.parent.mkdir(parents=True)
    mine.write_text("mine")
    done = install()
    assert done.returncode == 1 and "paper-analysis" in done.stdout
    assert mine.read_text() == "mine"
    assert not (home / ".claude/skills/academic-search").exists()
    assert install("--force").returncode == 0
    saved = list((home / ".config/pliego-research/backups").rglob("paper-analysis/SKILL.md"))
    assert [p.read_text() for p in saved] == ["mine"]


def test_a_symlink_is_never_written_through(install, home, tmp_path):
    target = tmp_path / "target"
    target.mkdir()
    (home / ".claude/skills").mkdir(parents=True)
    (home / ".claude/skills/research-gap").symlink_to(target)
    assert install().returncode == 1
    assert not list(target.iterdir())


def test_personal_changes_survive_update_and_uninstall(install, home):
    install()
    skill = home / ".claude/skills/research-gap/SKILL.md"
    skill.write_text("edited")
    assert install("update").returncode == 1
    assert install("status").returncode == 1
    assert skill.read_text() == "edited"
    install("uninstall")
    assert skill.read_text() == "edited"
    assert not (home / ".claude/skills/academic-search").exists()


def test_update_replaces_an_old_copy_and_keeps_the_configuration(install, home):
    install()
    config = home / ".config/pliego-research/config.yaml"
    config.write_text("institution: {name: Otra}\n")
    skill = home / ".claude/skills/research-gap/SKILL.md"
    manifest = home / ".config/pliego-research/installed.json"
    data = json.loads(manifest.read_text())
    skill.write_text("previous version")
    data["skills"]["research-gap"]["SKILL.md"] = hashlib.sha256(b"previous version").hexdigest()
    manifest.write_text(json.dumps(data))
    assert "hay una actualización" in install("status").stdout
    assert "actualizada" in install("update").stdout
    assert skill.read_bytes() == (SKILLS / "research-gap/SKILL.md").read_bytes()
    assert "Otra" in config.read_text()


# -- instructions ------------------------------------------------------------------------------


@pytest.mark.parametrize("name", sorted(NAMES))
def test_skill_is_well_formed_and_its_references_exist(name):
    text = (SKILLS / name / "SKILL.md").read_text(encoding="utf-8")
    _, front, body = text.split("---\n", 2)
    fields = dict(line.split(": ", 1) for line in front.splitlines())
    assert fields["name"] == name
    assert len(fields["description"]) < 1536 and ": " not in fields["description"]
    assert "$ARGUMENTS" in body and len(text.splitlines()) < 500
    paths = re.findall(r"\$\{CLAUDE_SKILL_DIR\}/([\w./-]+\.(?:md|py))", text)
    for path in paths:
        assert (SKILLS / name / path).resolve().is_file(), path
    for reference in re.findall(r"`(?:references/)?([a-z-]+\.md)`", body):
        if reference in {"progress.md", "search-log.md"}:
            continue
        assert (SKILLS / "academic-research/references" / reference).is_file(), reference


def test_nothing_depends_on_this_machine_or_carries_a_secret():
    for path in [ROOT / "config.example.yaml", *SKILLS.rglob("*.md"), *SKILLS.rglob("*.py")]:
        assert not re.search(r"/Users/|/home/\w", path.read_text(encoding="utf-8")), path
    config = (ROOT / "config.example.yaml").read_text(encoding="utf-8")
    keys = re.findall(r"^\s*(\w+):", config, re.M)
    assert not [k for k in keys if re.search(r"user|passw|token|cookie|secret|api_key", k)]
    assert "https://bibliotecas.uabc.mx/bases-de-datos/" in config


# -- records -----------------------------------------------------------------------------------


def test_add_writes_a_bibtex_that_pliego_imports_without_warnings(records, research):
    done = records("add", research, "-", items=[PAPER])
    assert json.loads(done.stdout)["added"] == ["munoz2024rd"], done.stderr
    parsed = parse_references(
        (research / "bibliography/import.bib").read_text(encoding="utf-8"), parse_bibtex
    )
    assert parsed.warnings == []
    [ref] = parsed.references
    assert (ref.citekey, ref.entry_type, ref.doi) == (
        "munoz2024rd",
        "inproceedings",
        "10.1000/abc_1",
    )
    assert ref.author == "Ana Muñoz and Li, Wei"
    assert dict(ref.fields)["pages"].strip("{}") == "1--8"
    assert records("check", research).returncode == 0


def test_duplicates_by_doi_or_title_are_not_added_and_lookalikes_are_reported(records, research):
    records("add", research, "-", items=[PAPER])
    again = {**PAPER, "title": "Another title", "doi": "10.1000/abc_1"}
    no_doi = {**PAPER, "title": PAPER["title"].upper(), "doi": ""}
    near = {**PAPER, "title": PAPER["title"] + "s", "doi": "10.1000/other"}
    out = json.loads(records("add", research, "-", items=[again, no_doi, near]).stdout)
    assert [d["kept"] for d in out["duplicates"]] == ["munoz2024rd"] * 2
    assert out["possible_duplicates"] == [
        {"id": "munoz2024rdb", "similar": "munoz2024rd", "kind": "possible"}
    ]
    assert len(rows(research / "screening.csv")) == 2


@pytest.mark.parametrize(
    "change",
    [
        {"year": ""},
        {"relevance": "Z"},
        {"invented": "x"},
        {"decision": "excluido"},
        {"url": "https://proxy.example.edu/login?ticket=ST-1"},
        {"url": "https://user:pw@example.org/"},
        {"url": "https://www.scopus.com.proxy.example.edu/record?eid=1"},
        {"url": "https://ieeexplore-ieee-org.proxy.example.edu/document/1"},
        {"url": "https://proxy.example.edu:2048/login?url=https://example.org/a"},
        {"url": "javascript:alert(1)"},
    ],
)
def test_an_invalid_record_writes_nothing(records, research, change):
    before = (research / "screening.csv").read_bytes()
    good = {**PAPER, "title": "Good", "doi": ""}
    done = records("add", research, "-", items=[good, {**PAPER, **change}])
    assert done.returncode == 1 and "errors" in done.stderr
    assert (research / "screening.csv").read_bytes() == before


def test_excluded_records_are_kept_out_of_the_bibliography(records, research):
    item = {**PAPER, "decision": "excluido", "exclusion_reason": "otro tema"}
    records("add", research, "-", items=[item])
    bib = research / "bibliography/import.bib"
    assert bib.read_text() == ""
    assert records("set", research, "munoz2024rd", "decision=incluido").returncode == 0
    assert "munoz2024rd" in bib.read_text()
    assert records("check", research).returncode == 0


def test_set_corrects_both_files(records, research):
    records("add", research, "-", items=[PAPER, {**PAPER, "title": "Other", "doi": ""}])
    done = records(
        "set", research, "munoz2024rd", "year=2025", "volume=7", "review_status=abstract"
    )
    assert done.returncode == 0, done.stderr
    bib = (research / "bibliography/import.bib").read_text()
    first, second = bib.split("\n\n")
    assert "year = {2025}" in first and "volume = {7}" in first and "2024," not in first
    assert "year = {2024}" in second
    assert rows(research / "screening.csv")[0]["review_status"] == "abstract"
    assert records("check", research).returncode == 0


def test_check_finds_damage(records, research):
    records("add", research, "-", items=[PAPER])
    (research / "bibliography/import.bib").write_text("")
    done = records("check", research)
    assert done.returncode == 1 and "sin entrada BibTeX" in done.stdout


def test_a_damaged_file_is_not_rewritten(records, research):
    path = research / "screening.csv"
    path.write_text(path.read_text() + "a,b\n")
    before = path.read_bytes()
    assert records("add", research, "-", items=[PAPER]).returncode == 1
    assert path.read_bytes() == before
    assert records("check", research).returncode == 1


def test_researches_are_separate_and_survive_a_second_init(records, research, tmp_path):
    records("add", research, "-", items=[PAPER])
    records("init", tmp_path / "root", "other")
    again = json.loads(records("init", tmp_path / "root", "demo").stdout)
    assert again["created"] == []
    assert len(rows(research / "screening.csv")) == 1
    assert rows(tmp_path / "root/other/screening.csv") == []
    assert records("add", tmp_path, "-", items=[PAPER]).returncode == 1


def test_a_project_with_its_own_layout_keeps_its_columns(records, research, tmp_path):
    header = (research / "screening.csv").read_text().strip().split(",")[:17]
    own = tmp_path / "own/literature"
    own.mkdir(parents=True)
    (own / "articles.csv").write_text(",".join(header) + "\n")
    (own / "references.bib").write_text("% Notes\n")
    assert records("add", tmp_path / "own", "-", items=[PAPER]).returncode == 0
    assert (own / "articles.csv").read_text().splitlines()[0].split(",") == header
    assert (own / "references.bib").read_text().startswith("% Notes\n")
    assert records("check", tmp_path / "own").returncode == 0
