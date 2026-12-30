"""``file://`` URI ⇄ project-relative path mapping for one project root.

The root is the ``realpath`` of the project directory. Every URI coming back from the
language server is mapped to a validated project-relative path or dropped (``None``):
non-``file`` schemes, remote hosts, paths outside the root (hence also outside the
projects root), reserved/invalid components and paths that traverse a symbolic link.
"""

from __future__ import annotations

import os
import unicodedata
from pathlib import Path, PurePosixPath
from urllib.parse import unquote, urlsplit

from latex_api.domain.errors import InvalidInput
from latex_api.infrastructure.fs.safe_paths import validate_relative_path


class UriMapper:
    def __init__(self, root: Path) -> None:
        real = os.path.realpath(root)
        self._root = real
        self._root_nfc = unicodedata.normalize("NFC", real)
        self.root_uri = Path(real).as_uri()

    @property
    def root(self) -> str:
        return self._root

    def to_uri(self, relative_path: str) -> str:
        """URI for an already validated project-relative path."""
        parts = validate_relative_path(relative_path)
        return Path(self._root, *parts).as_uri()

    def to_relative(self, uri: object) -> str | None:
        if not isinstance(uri, str) or len(uri) > 8192:
            return None
        try:
            parts = urlsplit(uri)
        except ValueError:
            return None
        if parts.scheme.lower() != "file" or parts.netloc not in ("", "localhost"):
            return None
        if parts.query or parts.fragment:
            return None
        try:
            path = unquote(parts.path, encoding="utf-8", errors="strict")
        except UnicodeDecodeError:
            return None
        if "\x00" in path or not path.startswith("/"):
            return None
        rel = self._strip_root(path)
        if rel is None:
            return None
        try:
            validate_relative_path(rel)
        except InvalidInput:
            return None
        # Reject anything whose resolution differs from the lexical path (symlink component).
        lexical = os.path.join(self._root, *PurePosixPath(rel).parts)
        if os.path.realpath(lexical) != lexical:
            return None
        return rel

    def _strip_root(self, path: str) -> str | None:
        for root, candidate in (
            (self._root, path),
            (self._root_nfc, unicodedata.normalize("NFC", path)),
        ):
            if candidate.startswith(root + "/"):
                rel = candidate[len(root) + 1 :]
                return rel or None
        return None
