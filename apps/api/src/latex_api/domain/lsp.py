"""Language-server domain rules: document versions and the per-project open-document registry.

A document is identified by its project-relative path. Editors version their buffers with
``(generation, version)``: ``generation`` is opaque and changes when the buffer is reloaded or
reopened, ``version`` increases within a generation. Rules:

* ``open`` replaces the state, unless it is older than the current state of the same
  generation (``STALE_VERSION``).
* ``change`` requires the current generation and a strictly higher version.
* A request is answered only for the current version; anything else is *stale*.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

from .errors import Conflict, InvalidInput

LSP_FILE_EXTENSIONS: frozenset[str] = frozenset({".tex", ".bib", ".sty", ".cls", ".ltx", ".dtx"})
MAX_OPEN_DOCUMENTS_PER_PROJECT = 128


@dataclass(frozen=True, slots=True)
class LspTarget:
    """A trusted project whose language server may be used; ``root`` is its real path."""

    project_id: str
    root: Path


@dataclass(frozen=True, slots=True, order=True)
class DocVersion:
    generation: str
    version: int


def check_lsp_extension(path: str) -> None:
    dot = path.rfind(".")
    if dot <= path.rfind("/") + 1 or path[dot:].lower() not in LSP_FILE_EXTENSIONS:
        raise InvalidInput(
            "Only .tex, .bib, .sty, .cls, .ltx and .dtx files use the language server",
            code="UNSUPPORTED_FILE_TYPE",
        )


@dataclass(eq=False)
class OpenDocument:
    path: str
    version: DocVersion
    text: str
    holders: set[str] = field(default_factory=set)  # session ids


class DocumentRegistry:
    """Open documents of one project (shared by that project's editor sessions)."""

    def __init__(self, *, max_documents: int = MAX_OPEN_DOCUMENTS_PER_PROJECT) -> None:
        self._docs: dict[str, OpenDocument] = {}
        self._max = max_documents

    def current(self, path: str) -> DocVersion | None:
        doc = self._docs.get(path)
        return doc.version if doc else None

    def open(self, session_id: str, path: str, version: DocVersion, text: str) -> None:
        doc = self._docs.get(path)
        if doc is None:
            if len(self._docs) >= self._max:
                raise Conflict("Too many open documents", code="TOO_MANY_DOCUMENTS")
            self._docs[path] = OpenDocument(path, version, text, {session_id})
            return
        if doc.version.generation == version.generation and version.version < doc.version.version:
            raise Conflict("Document version is older than the open one", code="STALE_VERSION")
        doc.version, doc.text = version, text
        doc.holders.add(session_id)

    def change(self, session_id: str, path: str, version: DocVersion, text: str) -> None:
        doc = self._docs.get(path)
        if doc is None:
            raise Conflict("Document is not open", code="DOCUMENT_NOT_OPEN")
        if doc.version.generation != version.generation or version.version <= doc.version.version:
            raise Conflict("Change is for an outdated document version", code="STALE_VERSION")
        doc.version, doc.text = version, text
        doc.holders.add(session_id)

    def close(self, session_id: str, path: str) -> bool:
        """Drop ``session_id``'s hold; True when nobody holds the document any more."""
        doc = self._docs.get(path)
        if doc is None:
            return False
        doc.holders.discard(session_id)
        if doc.holders:
            return False
        del self._docs[path]
        return True

    def release_session(self, session_id: str) -> list[str]:
        """Release every hold of a session; returns the paths that became closed."""
        closed = []
        for path in list(self._docs):
            doc = self._docs[path]
            if session_id in doc.holders and self.close(session_id, path):
                closed.append(path)
        return closed

    def snapshot(self) -> list[tuple[str, str]]:
        return [(d.path, d.text) for d in self._docs.values()]

    def __len__(self) -> int:
        return len(self._docs)


def classify_request_version(current: DocVersion | None, requested: DocVersion) -> str:
    """``"current"``, ``"stale"`` (older/other generation) or ``"ahead"`` (unknown future)."""
    if current is None:
        return "stale"
    if current == requested:
        return "current"
    if current.generation == requested.generation and requested.version > current.version:
        return "ahead"
    return "stale"
