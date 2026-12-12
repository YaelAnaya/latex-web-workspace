"""M3-02..05 units: URI mapping, sanitization, LSP→DTO mapping, document version rules."""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest
from api_helpers import REPO_ROOT

from latex_api.domain.errors import Conflict, InvalidInput
from latex_api.domain.lsp import (
    DocumentRegistry,
    DocVersion,
    check_lsp_extension,
    classify_request_version,
)
from latex_api.infrastructure.lsp.mapping import (
    map_completion,
    map_completion_batch,
    map_completion_item,
    map_diagnostics,
    map_hover,
    map_locations,
    map_symbols,
)
from latex_api.infrastructure.lsp.sanitize import sanitize_markdown, sanitize_plain
from latex_api.infrastructure.lsp.uris import UriMapper


@pytest.fixture
def root(tmp_path: Path) -> Path:
    project = tmp_path / "ws" / "tésis proj"
    (project / "chapters").mkdir(parents=True)
    (project / "chapters" / "intro.tex").write_text("x")
    (tmp_path / "ws" / "outside.tex").write_text("x")
    return Path(os.path.realpath(project))


# --- URIs -------------------------------------------------------------------------------


def test_uri_roundtrip_with_spaces_and_unicode(root: Path) -> None:
    uris = UriMapper(root)
    uri = uris.to_uri("chapters/intro.tex")
    assert uri.startswith("file:///") and "%20" in uri and "%C3%A9" in uri
    assert uris.to_relative(uri) == "chapters/intro.tex"
    assert uris.to_relative(uri.replace("file:///", "file://localhost/")) == "chapters/intro.tex"


@pytest.mark.parametrize(
    "suffix",
    [
        "/../outside.tex",  # lexical escape
        "/chapters/../../outside.tex",
        "/.git/config",  # reserved
        "/chapters//intro.tex",  # empty component
        "",  # the root itself is not a document
    ],
)
def test_uri_outside_or_invalid_is_dropped(root: Path, suffix: str) -> None:
    uris = UriMapper(root)
    assert uris.to_relative(uris.root_uri + suffix) is None


def test_uri_other_schemes_hosts_and_external_paths_dropped(root: Path) -> None:
    uris = UriMapper(root)
    for uri in (
        "https://example.com/x.tex",
        "file://evil.host" + str(root) + "/main.tex",
        "file:///etc/passwd",
        "file:///usr/local/texlive/2024/texmf-dist/tex/latex/base/article.cls",
        uris.root_uri + "-sibling/main.tex",
        uris.root_uri + "/main.tex?x=1",
        uris.root_uri + "/a%00b.tex",
        12,
        None,
    ):
        assert uris.to_relative(uri) is None, uri


def test_uri_through_symlink_dropped(root: Path) -> None:
    (root / "link").symlink_to(root.parent)
    uris = UriMapper(root)
    assert uris.to_relative(uris.root_uri + "/link/outside.tex") is None


def test_uri_nfd_root_matches(root: Path) -> None:
    import unicodedata

    uris = UriMapper(root)
    nfd = Path(unicodedata.normalize("NFD", str(root))).as_uri() + "/chapters/intro.tex"
    assert uris.to_relative(nfd) == "chapters/intro.tex"


# --- sanitization -----------------------------------------------------------------------


def test_sanitize_markdown_strips_active_content() -> None:
    raw = (
        "<script>alert(1)</script>**bold** [site](https://evil.example) "
        "![mathellipsis](data:image/png;base64,iVBOR|width=48,height=48) <b>x</b>"
        "<img src=x onerror=alert(1)> <!-- hidden --> <https://auto.link>\n[ref]: http://x\x07"
    )
    out = sanitize_markdown(raw)
    assert "<" not in out and "(http" not in out and "data:" not in out
    assert "**bold** site mathellipsis x" in out
    assert "https://auto.link" in out  # plain text, not a link
    assert "\x07" not in out and "[ref]" not in out


def test_sanitize_truncates_and_handles_non_strings() -> None:
    assert len(sanitize_markdown("a" * 100_000)) <= 8192
    assert sanitize_plain(None) == ""
    assert sanitize_plain("a\r\nb‮c") == "a\nbc"


# --- mapping ------------------------------------------------------------------------------


def _rng(a: int, b: int, c: int, d: int) -> dict:
    return {"start": {"line": a, "character": b}, "end": {"line": c, "character": d}}


def test_map_completion_minimal_dto_and_snippets() -> None:
    raw = {
        "isIncomplete": False,
        "items": [
            {
                "label": "thesistitle",
                "kind": 1,
                "detail": "user-defined",
                "sortText": "00",
                "textEdit": {"newText": "thesistitle", "range": _rng(40, 1, 40, 7)},
                "data": {"citation": {"uri": "file:///etc/passwd"}},
                "documentation": {"kind": "markdown", "value": "![x](data:image/png;base64,AA)"},
            },
            {"label": "env", "insertTextFormat": 2, "insertText": "\\begin{${1:name}}$0"},
            {"label": 5},
            "junk",
        ],
    }
    result = map_completion(raw)
    dumped = result.model_dump(by_alias=True)
    assert [i["label"] for i in dumped["items"]] == ["thesistitle", "env"]
    first = dumped["items"][0]
    assert first["textEdit"] == {"range": _rng(40, 1, 40, 7), "newText": "thesistitle"}
    # TexLab's own ``data`` is never passed through; ``data`` is the server-side handle (unset here)
    assert first["documentation"] == "x" and first["data"] is None
    assert dumped["items"][1]["insertText"] == "\\begin{name}"


def test_map_completion_drops_items_that_reference_files_outside_the_project(tmp_path) -> None:
    root = tmp_path / "proj"
    root.mkdir()
    (root / "a.tex").write_text("x")
    uris = UriMapper(root)
    inside = (root / "a.tex").as_uri()
    raw = [
        {"label": "ok-inside", "data": {"label": {"uri": inside}}},
        {"label": "ok-plain", "data": {"index": 3}, "detail": "Section 1"},
        {"label": "outside-data", "data": {"a": [{"uri": "file:///etc/passwd"}]}},
        {"label": "outside-parent", "data": {"uri": (tmp_path / "x.tex").as_uri()}},
        {"label": "outside-detail", "detail": "file:///home/u/secret.bib"},
        {"label": "remote", "data": "file://evil.example/share/x.tex"},
    ]
    kept = [i.label for i in map_completion(raw, uris).items]
    assert kept == ["ok-inside", "ok-plain"]
    # without a mapper nothing is filtered (the DTO never carries `data` anyway)
    assert len(map_completion(raw).items) == 6


def test_map_completion_batch_keeps_raw_items_aligned_with_the_dto() -> None:
    raw = [
        {"label": "a", "data": {"k": 1}},
        {"label": 5},
        {"label": "b", "data": {"k": 2}},
        "junk",
    ]
    result, raws = map_completion_batch(raw)
    assert [i.label for i in result.items] == ["a", "b"]
    assert raws == [raw[0], raw[2]]
    assert map_completion_batch(None) == (map_completion(None), [])


def test_map_completion_item_sanitizes_documentation_like_hover(tmp_path) -> None:
    root = tmp_path / "proj"
    root.mkdir()
    uris = UriMapper(root)
    item = map_completion_item(
        {
            "label": "knuth1984",
            "detail": "x\x07y",
            "documentation": {
                "kind": "markdown",
                "value": "<script>alert(1)</script>**D. Knuth** [t](https://evil.example)"
                " ![i](data:image/png;base64,AA) <b>b</b>",
            },
            "data": {"citation": {"uri": (root / "refs.bib").as_uri()}},
        },
        uris,
    )
    assert item is not None and item.data is None
    assert item.documentation == "alert(1)**D. Knuth** t i b" and item.detail == "xy"
    capped = map_completion_item({"label": "c", "documentation": "z" * 20000}, uris)
    assert capped is not None and capped.documentation is not None
    assert len(capped.documentation) == 8192
    assert map_completion_item({"label": "o", "data": {"uri": "file:///etc/passwd"}}, uris) is None
    assert map_completion_item(None, uris) is None


def test_map_completion_caps_items() -> None:
    result = map_completion([{"label": f"c{i}"} for i in range(700)])
    assert len(result.items) == 500 and result.is_incomplete


def test_map_hover_variants() -> None:
    assert map_hover(None) is None
    assert map_hover({"contents": {"kind": "markdown", "value": "<i></i>"}}) is None
    plain = map_hover(
        {"contents": {"kind": "plaintext", "value": "pkg <b>"}, "range": _rng(3, 1, 3, 4)}
    )
    assert plain is not None and plain.kind == "plaintext" and plain.contents == "pkg <b>"
    legacy = map_hover({"contents": ["a [b](http://c)", {"language": "latex", "value": "\\x"}]})
    assert legacy is not None and legacy.contents == "a b\n\n\\x"


def test_map_locations_filters_and_prefers_selection_range(root: Path) -> None:
    uris = UriMapper(root)
    inside = uris.to_uri("chapters/intro.tex")
    raw = [
        {
            "targetUri": inside,
            "targetRange": _rng(0, 0, 27, 289),
            "targetSelectionRange": _rng(0, 29, 0, 38),
        },
        {"uri": inside, "range": _rng(0, 29, 0, 38)},  # duplicate after normalization
        {"uri": "file:///etc/passwd", "range": _rng(0, 0, 0, 1)},
        {"uri": inside, "range": _rng(5, 5, 4, 0)},  # inverted range
    ]
    locs = [loc.model_dump(by_alias=True) for loc in map_locations(raw, uris)]
    assert locs == [{"path": "chapters/intro.tex", "range": _rng(0, 29, 0, 38)}]


def test_map_symbols_hierarchical_passthrough(root: Path) -> None:
    raw = [
        {
            "name": "Resultados",
            "kind": 2,
            "detail": "sec:results",
            "range": _rng(22, 0, 37, 11),
            "selectionRange": _rng(22, 20, 22, 39),
            "children": [{"name": "Table", "kind": 6, "range": _rng(26, 0, 37, 11)}],
        }
    ]
    syms = map_symbols(raw, UriMapper(root), "main.tex")
    assert syms[0].name == "Resultados" and syms[0].children[0].name == "Table"
    assert syms[0].children[0].selection_range == syms[0].children[0].range


def test_map_symbols_flat_symbol_information_to_hierarchy(root: Path) -> None:
    uris = UriMapper(root)
    main = uris.to_uri("main.tex")

    def sym(name: str, rng: dict, uri: str = main) -> dict:
        return {"name": name, "kind": 2, "location": {"uri": uri, "range": rng}}

    raw = [
        sym("Sub 1.1", _rng(3, 0, 6, 0)),
        sym("Chapter 1", _rng(0, 0, 10, 0)),
        sym("Section 1", _rng(1, 0, 8, 0)),
        sym("Section 2", _rng(8, 0, 10, 0)),
        sym("Chapter 2", _rng(10, 0, 20, 0)),
        sym("Other file", _rng(0, 0, 1, 0), uris.to_uri("chapters/intro.tex")),
        sym("Sub 1.2", _rng(6, 0, 8, 0)),
    ]
    tree = map_symbols(raw, uris, "main.tex")

    def shape(nodes):
        return [(n.name, shape(n.children)) for n in nodes]

    assert shape(tree) == [
        (
            "Chapter 1",
            [("Section 1", [("Sub 1.1", []), ("Sub 1.2", [])]), ("Section 2", [])],
        ),
        ("Chapter 2", []),
    ]


def test_map_diagnostics_severity_tags_and_sanitizing() -> None:
    raw = [
        {"range": _rng(1, 0, 1, 4), "severity": 1, "message": "Undefined reference", "code": 10},
        {"range": _rng(2, 0, 2, 4), "severity": 4, "message": "Unused\x07 label", "tags": [1, 9]},
        {"range": _rng(2, 0, 2, 4), "message": ""},
        {"message": "no range"},
    ]
    out = [d.model_dump(by_alias=True) for d in map_diagnostics(raw, "main.tex")]
    assert [d["severity"] for d in out] == ["error", "hint"]
    assert out[0]["code"] == "10" and out[0]["source"] == "lsp" and out[0]["path"] == "main.tex"
    assert out[1]["message"] == "Unused label" and out[1]["tags"] == ["unnecessary"]


# --- domain version rules --------------------------------------------------------------------


def test_registry_open_change_close_and_stale_rules() -> None:
    reg = DocumentRegistry()
    reg.open("s1", "main.tex", DocVersion("g1", 1), "a")
    reg.change("s1", "main.tex", DocVersion("g1", 2), "ab")
    with pytest.raises(Conflict) as exc:
        reg.change("s1", "main.tex", DocVersion("g1", 2), "x")  # not newer
    assert exc.value.code == "STALE_VERSION"
    with pytest.raises(Conflict):
        reg.change("s1", "main.tex", DocVersion("g0", 9), "x")  # old generation
    with pytest.raises(Conflict):
        reg.open("s1", "main.tex", DocVersion("g1", 1), "a")  # older open, same generation
    reg.open("s2", "main.tex", DocVersion("g2", 0), "reload")  # new generation replaces
    assert reg.current("main.tex") == DocVersion("g2", 0)
    assert reg.snapshot() == [("main.tex", "reload")]
    assert reg.close("s1", "main.tex") is False  # s2 still holds it
    assert reg.release_session("s2") == ["main.tex"] and len(reg) == 0
    with pytest.raises(Conflict) as exc:
        reg.change("s1", "main.tex", DocVersion("g2", 1), "x")
    assert exc.value.code == "DOCUMENT_NOT_OPEN"


def test_classify_request_version() -> None:
    cur = DocVersion("g", 5)
    assert classify_request_version(cur, DocVersion("g", 5)) == "current"
    assert classify_request_version(cur, DocVersion("g", 4)) == "stale"
    assert classify_request_version(cur, DocVersion("old", 9)) == "stale"
    assert classify_request_version(cur, DocVersion("g", 6)) == "ahead"
    assert classify_request_version(None, DocVersion("g", 1)) == "stale"


@pytest.mark.parametrize("path", ["main.tex", "refs.BIB", "a/b.sty", "x.cls"])
def test_extension_allowed(path: str) -> None:
    check_lsp_extension(path)


@pytest.mark.parametrize("path", ["image.png", "Makefile", ".tex", "dir.tex/x", "a.tex.sh"])
def test_extension_rejected(path: str) -> None:
    with pytest.raises(InvalidInput):
        check_lsp_extension(path)


# --- contract schema export ----------------------------------------------------------------


def test_lsp_schema_file_is_current() -> None:
    from latexws_contracts.lsp import dump_lsp_json_schema

    committed = REPO_ROOT / "packages" / "api-client" / "lsp.schema.json"
    assert committed.read_text(encoding="utf-8") == dump_lsp_json_schema(), (
        "regenerate: uv run python -m latexws_contracts.lsp > packages/api-client/lsp.schema.json"
    )
    schema = json.loads(committed.read_text())
    client = schema["$defs"]["LspClientMessage"]
    methods = sorted(client["discriminator"]["mapping"])
    assert methods == sorted(
        [
            "open",
            "change",
            "close",
            "save",
            "complete",
            "resolve",
            "hover",
            "definition",
            "references",
            "symbols",
            "cancel",
        ]
    )
