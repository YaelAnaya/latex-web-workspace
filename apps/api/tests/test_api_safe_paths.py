from __future__ import annotations

import os
from pathlib import Path

import pytest

from latex_api.domain.errors import InvalidInput, NotFound, ServiceUnavailable
from latex_api.domain.projects import root_key_for, roots_overlap
from latex_api.infrastructure.fs.safe_paths import (
    SafeRoot,
    is_reserved_component,
    validate_relative_path,
)


@pytest.mark.parametrize(
    ("raw", "code"),
    [
        ("", "PATH_INVALID"),
        ("../etc", "PATH_TRAVERSAL"),
        ("a/../b", "PATH_TRAVERSAL"),
        ("./a", "PATH_TRAVERSAL"),
        ("/etc/passwd", "PATH_ABSOLUTE"),
        ("C:/x", "PATH_ABSOLUTE"),
        ("a\\b", "PATH_INVALID_CHARACTER"),
        ("a\x00b", "PATH_INVALID_CHARACTER"),
        ("a\nb", "PATH_INVALID_CHARACTER"),
        ("a//b", "PATH_INVALID"),
        ("a/", "PATH_INVALID"),
        (".git", "PATH_RESERVED"),
        ("x/.GIT/y", "PATH_RESERVED"),
        (".latexws", "PATH_RESERVED"),
        (".git.", "PATH_RESERVED"),
        ("a" * 256, "PATH_TOO_LONG"),
        ("/".join(["abcdefghij"] * 100), "PATH_TOO_LONG"),
    ],
)
def test_rejects_unsafe_paths(raw: str, code: str) -> None:
    with pytest.raises(InvalidInput) as exc:
        validate_relative_path(raw)
    assert exc.value.code == code


@pytest.mark.parametrize(
    "raw",
    [
        ".git\u200c/config",  # ZWNJ
        ".gi\u200bt",  # ZWSP
        "\u202e.git",  # RLO bidi override
        "\ufeff.git",  # BOM
        ".git\ufe0f",  # variation selector
        ".g\u00adit",  # soft hyphen
        ".\u034fgit",
        "a/.latexws\u2060",
        "\U000e0001.git",  # tag character
        "ok\u200dname",  # any ignorable code point is refused, not only reserved lookalikes
    ],
)
def test_rejects_ignorable_codepoints(raw: str) -> None:
    with pytest.raises(InvalidInput) as exc:
        validate_relative_path(raw)
    assert exc.value.code in {"PATH_INVALID_CHARACTER", "PATH_RESERVED"}


@pytest.mark.parametrize(
    "raw",
    [
        "GIT~1/config",
        "git~1",
        "a/Git~2",
        "LATEXW~1",
        "latexws~1",
        "git~1 ",
        "git~1.",
        ".git ",
        ".git. .",
        ".git::$INDEX_ALLOCATION",
        ".latexws:stream",
    ],
)
def test_rejects_ntfs_aliases_of_reserved_names(raw: str) -> None:
    with pytest.raises(InvalidInput) as exc:
        validate_relative_path(raw)
    assert exc.value.code == "PATH_RESERVED"


def test_is_reserved_component_matches_aliases() -> None:
    assert is_reserved_component(".g\u200cit")
    assert is_reserved_component("GIT~1")
    assert not is_reserved_component("gitignore")
    assert not is_reserved_component("git~x")
    assert not is_reserved_component("digit~1")


@pytest.mark.parametrize("raw", ["paper", "a/b c/ü", "thèse/chap", ".hidden", "x.git"])
def test_accepts_safe_paths(raw: str) -> None:
    assert "/".join(validate_relative_path(raw)) == raw


def test_root_key_normalization() -> None:
    nfd = "the\u0301se"
    assert root_key_for(nfd) == root_key_for("thése".upper())
    assert roots_overlap("a", "a/b") and roots_overlap("a/b", "a")
    assert not roots_overlap("a", "ab") and not roots_overlap("a/b", "a/c")


def test_symlink_components_rejected(tmp_path: Path) -> None:
    root = tmp_path / "ws"
    (root / "real" / "sub").mkdir(parents=True)
    outside = tmp_path / "outside"
    outside.mkdir()
    os.symlink(outside, root / "escape")
    os.symlink(root / "real", root / "alias")
    safe = SafeRoot(root)
    for parts in (("escape",), ("alias", "sub"), ("alias",)):
        with pytest.raises(InvalidInput) as exc, safe.open_dir(parts):
            pass
        assert exc.value.code == "PATH_SYMLINK"
    assert safe.kind_of(("escape",)) == "symlink"
    assert safe.kind_of(("real", "sub")) == "dir"
    assert safe.kind_of(("missing",)) is None
    with pytest.raises(NotFound), safe.open_dir(("missing",)):
        pass
    assert safe.list_subdirectories(()) == ["real"]


def test_file_is_not_directory(tmp_path: Path) -> None:
    (tmp_path / "f.tex").write_text("x")
    with pytest.raises(InvalidInput) as exc, SafeRoot(tmp_path).open_dir(("f.tex",)):
        pass
    assert exc.value.code == "PATH_NOT_DIRECTORY"


def test_missing_root_is_unavailable_and_not_created(tmp_path: Path) -> None:
    safe = SafeRoot(tmp_path / "nope")
    with pytest.raises(ServiceUnavailable):
        safe.real_root()
    assert not (tmp_path / "nope").exists()


def test_reserved_dirs_hidden_from_listing(tmp_path: Path) -> None:
    for name in (".git", ".latexws", "ok", "With Space"):
        (tmp_path / name).mkdir()
    (tmp_path / "file.tex").write_text("")
    assert SafeRoot(tmp_path).list_subdirectories(()) == ["With Space", "ok"]
