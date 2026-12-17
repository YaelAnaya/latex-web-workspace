"""ADR-0007 §3: BibTeX serializer round trip, DOI normalisation, import classification, limits
and detection of ``pliego.bib`` in the root ``.tex``."""

from __future__ import annotations

import json
from datetime import UTC, datetime

import pytest
from api_helpers import REPO_ROOT
from latexws_contracts import library as contract

from latex_api.application.library_bibtex import parse_references, render_library_file
from latex_api.application.library_service import classify
from latex_api.domain import library as domain
from latex_api.domain.library import (
    LIBRARY_FILE_HEADER,
    Reference,
    loads_library_file,
    normalize_doi,
)
from latex_api.infrastructure.bibliography.parser import parse_bibtex
from latex_api.infrastructure.bibliography.serializer import serialize_entries, serialize_entry

FIXTURES = sorted((REPO_ROOT / "tests" / "fixtures" / "bibtex").glob("*.json"))


def _shape(text: str) -> list[tuple[str, str, tuple[tuple[str, str], ...]]]:
    return [
        (e.type, e.key, tuple((f.name, f.value) for f in e.fields))
        for e in parse_bibtex(text).entries
    ]


def _round_trip(text: str) -> None:
    entries = _shape(text)
    written = serialize_entries(entries)
    assert _shape(written) == entries
    assert parse_bibtex(written).warnings == ()
    assert serialize_entries(_shape(written)) == written  # stable


@pytest.mark.parametrize("fixture", FIXTURES, ids=lambda p: p.stem)
def test_round_trip_over_parser_fixtures(fixture) -> None:
    _round_trip(json.loads(fixture.read_text(encoding="utf-8"))["input"])


def test_round_trip_hard_cases() -> None:
    text = (
        '@string{jan = "January"}\n'
        "@Article(Knuth:84-tex,\n"
        '  Title = "The {\\TeX}book: {nested {deep {deeper}}}",\n'
        '  month = jan # "~" # {1st} # 2,\n'
        "  author = {Pérez, José and 李 雷 and Ünal, Ö. and 𝒜𝓁𝒻𝓇𝑒𝒹},\n"
        '  note = {50\\% off, a {"quoted"} brace},\n'
        "  pages = 12--34,\n"
        "  year = 1984)\n"
        "@misc{empty,}\n"
        "@book{multi,\n  abstract = {line one\n    line two},\n}\n"
    )
    _round_trip(text)
    written = serialize_entries(_shape(text))
    assert written.startswith("@article{Knuth:84-tex,\n  title = ")
    assert '  month = jan # "~" # {1st} # 2,\n' in written
    assert "@misc{empty,\n}\n" in written


def test_serialize_entry_format() -> None:
    out = serialize_entry("article", "k", [("title", "{T}"), ("year", "2020")])
    assert out == "@article{k,\n  title = {T},\n  year = 2020,\n}\n"


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("10.1000/ABC", "10.1000/abc"),
        ("https://doi.org/10.1000/ABC", "10.1000/abc"),
        ("http://dx.doi.org/10.1000/x", "10.1000/x"),
        ("doi:10.1000/x", "10.1000/x"),
        ("DOI: 10.1000/x ", "10.1000/x"),
        ("  ", None),
        (None, None),
    ],
)
def test_normalize_doi(raw, expected) -> None:
    assert normalize_doi(raw) == expected


def test_limits_match_the_contract() -> None:
    for name in (
        "CITEKEY_MAX",
        "FIELDS_MAX",
        "FIELD_VALUE_MAX",
        "IMPORT_MAX_BYTES",
        "IMPORT_MAX_ENTRIES",
        "BATCH_MAX",
    ):
        assert getattr(domain, name) == getattr(contract, name), name


def test_parse_references_reports_limits_and_derives_columns() -> None:
    long_key = "k" * (domain.CITEKEY_MAX + 1)
    big = "x" * (domain.FIELD_VALUE_MAX + 1)
    many = ",\n".join(f"  f{i} = {{v}}" for i in range(domain.FIELDS_MAX + 1))
    text = (
        "@article{ok, author = {Doe, {J}ane}, title = {A {B} c}, date = {2020-01},"
        " doi = {https://doi.org/10.1/X}}\n"
        f"@misc{{{long_key}, title = {{t}}}}\n"
        f"@misc{{big, note = {{{big}}}}}\n"
        f"@misc{{many,\n{many}\n}}\n"
        "@misc{broken, title = }\n"
    )
    parsed = parse_references(text, parse_bibtex)
    assert [r.citekey for r in parsed.references] == ["ok"]
    ok = parsed.references[0]
    assert (ok.author, ok.title, ok.year, ok.doi) == ("Doe, Jane", "A B c", "2020-01", "10.1/x")
    kinds = [w.kind for w in parsed.warnings]
    assert kinds.count("invalid") == 3 and kinds.count("malformed") == 1
    assert parsed.entry_count == 4


def _ref(ref_id: str, bibtex: str) -> Reference:
    data = parse_references(bibtex, parse_bibtex).references[0]
    now = datetime.now(UTC)
    return Reference(ref_id, data, now, now)


def test_classify_new_identical_conflicts_and_payload_duplicates() -> None:
    lib = [
        _ref("r1", "@article{knuth, title = {TeX}, year = 1984}"),
        _ref("r2", "@book{lamport, title = {LaTeX}, doi = {10.1/lamport}}"),
    ]
    payload = parse_references(
        "@article{knuth,\n  year = 1984,\n  title =   {TeX}}\n"  # identical (order, spaces)
        "@article{Knuth2, title = {X}}\n"  # new
        "@article{KNUTH, title = {Other}}\n"  # same folded key again: in-payload duplicate
        "@book{lamport, title = {LaTeX 2e}}\n"  # conflict by citekey
        "@book{lamport94, doi = {https://doi.org/10.1/LAMPORT}}\n"  # conflict by DOI
        "@misc{a, doi = {10.9/z}}\n"  # new
        "@misc{b, doi = {10.9/z}}\n",  # DOI repeated in the payload
        parse_bibtex,
    ).references
    by_key = {r.data.folded: r for r in lib}
    by_doi = {r.data.doi: r for r in lib if r.data.doi}
    items, warnings = classify(payload, by_key, by_doi)
    got = [(i.data.citekey, i.status, i.existing_id, i.reason) for i in items]
    assert got == [
        ("knuth", "identical", "r1", None),
        ("Knuth2", "new", None, None),
        ("KNUTH", "conflict", None, "citekey"),
        ("lamport", "conflict", "r2", "citekey"),
        ("lamport94", "conflict", "r2", "doi"),
        ("a", "new", None, None),
        ("b", "conflict", None, "doi"),
    ]
    assert [w.kind for w in warnings] == ["duplicate-key"]


def test_render_library_file_sorts_and_heads() -> None:
    refs = parse_references(
        "@misc{zeta, title = {Z}}\n@misc{Alpha, title = {A}}\n@misc{beta, title = {B}}\n",
        parse_bibtex,
    ).references
    text = render_library_file(refs, serialize_entries).decode()
    assert text.startswith(LIBRARY_FILE_HEADER + "\n@misc{Alpha,")
    assert [e.key for e in parse_bibtex(text).entries] == ["Alpha", "beta", "zeta"]
    assert render_library_file([], serialize_entries).decode() == LIBRARY_FILE_HEADER


@pytest.mark.parametrize(
    ("tex", "loaded"),
    [
        ("\\addbibresource{pliego.bib}", True),
        ("\\addbibresource[label=x]{ pliego.bib }", True),
        ("\\bibliography{refs, pliego}", True),
        ("\\bibliography{refs,pliego.bib}", True),
        ("% \\addbibresource{pliego.bib}", False),
        ("text % \\bibliography{pliego}", False),
        ("50\\% \\addbibresource{pliego.bib}", True),
        ("\\bibliography{refs}\n\\bibliographystyle{pliego}", False),
        ("\\addbibresource{other.bib}", False),
        ("", False),
    ],
)
def test_loads_library_file(tex: str, loaded: bool) -> None:
    assert loads_library_file(tex) is loaded
