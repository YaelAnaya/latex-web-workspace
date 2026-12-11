"""M6-01: BibTeX parser against the fixtures shared with the frontend (parity)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from api_helpers import REPO_ROOT

from latex_api.infrastructure.bibliography.parser import Span, parse_bibtex

FIXTURES = sorted((REPO_ROOT / "tests" / "fixtures" / "bibtex").glob("*.json"))


def pair(s: Span) -> list[int]:
    return [s.start, s.end]


def test_fixtures_present() -> None:
    assert len(FIXTURES) >= 20


@pytest.mark.parametrize("path", FIXTURES, ids=lambda p: p.stem)
def test_shared_fixture(path: Path) -> None:
    fixture = json.loads(path.read_text(encoding="utf-8"))
    result = parse_bibtex(fixture["input"])
    actual = {
        "entries": [
            {
                "type": e.type,
                "key": e.key,
                "range": pair(e.range),
                "keyRange": pair(e.key_range),
                "fields": [
                    {
                        "name": f.name,
                        "range": pair(f.range),
                        "nameRange": pair(f.name_range),
                        "valueRange": pair(f.value_range),
                        "value": f.value,
                        "plain": f.plain,
                    }
                    for f in e.fields
                ],
            }
            for e in result.entries
        ],
        "warnings": [
            {"code": w.code, "range": pair(w.range), "line": w.line} for w in result.warnings
        ],
    }
    assert actual == fixture["expected"]
    # Ranges are UTF-16 offsets: slice through the UTF-16 encoding to check them.
    utf16 = fixture["input"].encode("utf-16-le")

    def at(s: Span) -> str:
        return utf16[s.start * 2 : s.end * 2].decode("utf-16-le")

    for e in result.entries:
        assert at(e.range).startswith("@")
        assert at(e.key_range) == e.key
        for f in e.fields:
            assert at(f.value_range) == f.value
            assert at(f.name_range).lower() == f.name


def test_thesis_fixture_preserves_everything_it_does_not_model() -> None:
    text = (REPO_ROOT / "tests/fixtures/projects/thesis/refs.bib").read_text(encoding="utf-8")
    result = parse_bibtex(text)
    assert [e.key for e in result.entries] == ["knuth1984", "lamport1994", "doe2020"]
    assert "x-custom" in [f.name for f in result.entries[0].fields]
    assert result.warnings == ()
