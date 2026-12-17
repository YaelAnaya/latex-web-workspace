"""Bibliography index DTOs (M6-01, FR-11): ``GET /projects/{projectId}/bibliography``.

The API indexes the **saved** ``.bib`` files; the frontend merges in live parses of dirty
buffers. Ranges are half-open ``[start, end)`` offsets in UTF-16 code units over the text as the
editor sees it (BOM stripped, line endings normalised to ``\\n``), so they apply directly to a
CodeMirror document.
"""

from __future__ import annotations

from typing import Literal

from pydantic import Field

from ._base import CamelModel

BibWarningKind = Literal["duplicate-key", "malformed", "unreadable", "library-conflict"]
BibSource = Literal["project", "library"]


class BibRange(CamelModel):
    start: int = Field(ge=0)
    end: int = Field(ge=0)


class BibEntry(CamelModel):
    key: str
    type: str = Field(description="Lowercased entry type, e.g. ``article``")
    author: str | None = Field(default=None, description="Plain text (braces removed)")
    title: str | None = None
    year: str | None = None
    path: str = Field(description="Project-relative path of the ``.bib`` file")
    source: BibSource = Field(
        default="project",
        description="``library`` for entries of the generated ``pliego.bib``, else ``project``",
    )
    range: BibRange = Field(description="The whole entry, ``@`` to closing delimiter")
    key_range: BibRange


class BibWarning(CamelModel):
    kind: BibWarningKind
    message: str
    path: str
    range: BibRange | None = None
    line: int | None = Field(default=None, description="1-based line of the problem")
    key: str | None = None
    reason: str | None = Field(
        default=None, description="Parser code for ``malformed``, error code for ``unreadable``"
    )


class BibFile(CamelModel):
    path: str
    source: BibSource = "project"
    entry_count: int
    disk_hash: str = Field(description="SHA-256 of the indexed bytes")


class BibliographyIndex(CamelModel):
    entries: list[BibEntry]
    warnings: list[BibWarning] = Field(
        description=(
            "All project-wide warnings (not filtered by ``query``), capped at 500. "
            "``library-conflict``: a key defined both in a project ``.bib`` and in ``pliego.bib`` "
            "(reported on the project file's entry)"
        )
    )
    files: list[BibFile] = Field(description="Every ``.bib`` file that was indexed")
    total: int = Field(description="Entries matching ``query`` across all pages")
    next_cursor: str | None = None
