"""Bibliography index of the saved ``.bib`` files (M6-01, FR-11).

Every ``.bib`` file below the project root is read through the safe filesystem (no symlinks),
parsed with the tolerant BibTeX parser and cached **by the SHA-256 of its bytes**, so an
unchanged file is never parsed twice. Entries are filtered/sorted/paged; project-wide warnings
(malformed entries, duplicate keys across the whole ``.bib`` set, unreadable files) are always
returned in full. The active, unsaved buffer is parsed by the frontend with the same parser
and merged there (BACKEND_SCHEMA §2).

Offsets are relative to the text as the editor sees it: BOM stripped, CRLF/CR turned into LF.
"""

from __future__ import annotations

import base64
import json
import threading
from collections import OrderedDict, deque
from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING

from latex_api.domain.errors import InvalidInput, PayloadTooLarge
from latex_api.domain.files import FileKind, ProjectFilesystem, natural_key, sha256_hex
from latex_api.domain.library import LIBRARY_FILE
from latex_api.domain.ports import UnitOfWorkFactory

from .context import CallContext
from .guard import Guard
from .pending_edits import load_project

if TYPE_CHECKING:
    from latex_api.infrastructure.bibliography.parser import (
        BibEntry,
        ParseResult,
        ParseWarning,
        Span,
    )

MAX_BIB_FILES = 200
MAX_DIRECTORIES = 2000
MAX_DEPTH = 12
MAX_WARNINGS = 500
MAX_PAGE = 500
CACHE_SIZE = 256

PARSE_MESSAGES = {
    "missing-type": "Expected an entry type after '@'",
    "missing-open": "Expected '{' or '(' after the entry type",
    "missing-key": "The entry has no citation key",
    "expected-comma": "Expected ',' or a closing delimiter",
    "expected-equals": "Expected '=' after the field name",
    "expected-field-name": "Expected a field name",
    "expected-value": "Expected a field value",
    "unexpected-eof": "Unexpected end of file inside an entry",
}


@dataclass(frozen=True, slots=True)
class IndexedEntry:
    key: str
    type: str
    author: str | None
    title: str | None
    year: str | None
    path: str
    range: Span
    key_range: Span
    source: str = "project"  # "library" for the generated pliego.bib


@dataclass(frozen=True, slots=True)
class IndexWarning:
    kind: str
    message: str
    path: str
    range: Span | None = None
    line: int | None = None
    key: str | None = None
    reason: str | None = None


@dataclass(frozen=True, slots=True)
class IndexedFile:
    path: str
    entry_count: int
    disk_hash: str
    source: str = "project"


@dataclass(frozen=True, slots=True)
class BibliographyPage:
    entries: list[IndexedEntry]
    warnings: list[IndexWarning]
    files: list[IndexedFile]
    total: int
    next_cursor: str | None


Parse = Callable[[str], "ParseResult"]


def normalize_editor_text(data: bytes) -> str:
    """Decode strict UTF-8 the way the editor does (BOM stripped, line endings to LF)."""
    text = data.decode("utf-8")
    if text.startswith("﻿"):
        text = text[1:]
    return text.replace("\r\n", "\n").replace("\r", "\n")


class _ParseCache:
    """Small LRU keyed by the SHA-256 of the file bytes."""

    def __init__(self, size: int) -> None:
        self._size = size
        self._items: OrderedDict[str, ParseResult] = OrderedDict()
        self._lock = threading.Lock()

    def get(self, digest: str) -> ParseResult | None:
        with self._lock:
            result = self._items.get(digest)
            if result is not None:
                self._items.move_to_end(digest)
            return result

    def put(self, digest: str, result: ParseResult) -> None:
        with self._lock:
            self._items[digest] = result
            self._items.move_to_end(digest)
            while len(self._items) > self._size:
                self._items.popitem(last=False)


def _encode_cursor(sort_key: tuple[str, str, int]) -> str:
    raw = json.dumps(list(sort_key), ensure_ascii=False).encode()
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _decode_cursor(cursor: str) -> tuple[str, str, int]:
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4))
        key, path, start = json.loads(raw.decode("utf-8"))
        if not (isinstance(key, str) and isinstance(path, str) and type(start) is int):
            raise ValueError
    except (ValueError, TypeError, UnicodeDecodeError) as exc:
        raise InvalidInput("Invalid cursor", code="CURSOR_INVALID") from exc
    return (key, path, start)


def _plain(entry: BibEntry, name: str) -> str | None:
    field = entry.field(name)
    return field.plain if field is not None and field.plain else None


def _sort_key(entry: IndexedEntry) -> tuple[str, str, int]:
    return (entry.key.casefold(), entry.path, entry.range.start)


class BibliographyService:
    def __init__(
        self,
        *,
        uow_factory: UnitOfWorkFactory,
        guard: Guard,
        fs: ProjectFilesystem,
        parse: Parse,
        max_source_bytes: int,
    ) -> None:
        self._uow = uow_factory
        self._guard = guard
        self._fs = fs
        self._parse = parse
        self._max_bytes = max_source_bytes
        self._cache = _ParseCache(CACHE_SIZE)

    def _bib_paths(self, root: str) -> list[str]:
        found: list[str] = []
        queue: deque[tuple[str, int]] = deque([("", 0)])
        visited = 0
        while queue and visited < MAX_DIRECTORIES and len(found) < MAX_BIB_FILES:
            directory, depth = queue.popleft()
            visited += 1
            for node in self._fs.list_dir(root, directory):
                if node.kind is FileKind.DIR:
                    if depth < MAX_DEPTH:
                        queue.append((node.path, depth + 1))
                elif node.name.lower().endswith(".bib"):
                    found.append(node.path)
        found.sort(key=natural_key)
        return found[:MAX_BIB_FILES]

    def _index_file(
        self, root: str, path: str
    ) -> tuple[IndexedFile, ParseResult | None, IndexWarning | None]:
        try:
            data = self._fs.read_file(root, path, max_bytes=self._max_bytes)
        except PayloadTooLarge:
            return IndexedFile(path, 0, ""), None, self._unreadable(path, "FILE_TOO_LARGE")
        if data is None:
            return IndexedFile(path, 0, ""), None, self._unreadable(path, "PATH_NOT_FOUND")
        digest = sha256_hex(data)
        result = self._cache.get(digest)
        if result is None:
            try:
                text = normalize_editor_text(data)
            except UnicodeDecodeError:
                return IndexedFile(path, 0, digest), None, self._unreadable(path, "NOT_UTF8")
            result = self._parse(text)
            self._cache.put(digest, result)
        return IndexedFile(path, len(result.entries), digest), result, None

    @staticmethod
    def _unreadable(path: str, reason: str) -> IndexWarning:
        messages = {
            "FILE_TOO_LARGE": "The file is too large to index",
            "NOT_UTF8": "The file is not valid UTF-8 and was not indexed",
            "PATH_NOT_FOUND": "The file disappeared while indexing",
        }
        return IndexWarning("unreadable", messages[reason], path, reason=reason)

    def index(
        self,
        ctx: CallContext,
        project_id: str,
        *,
        query: str,
        cursor: str | None,
        limit: int,
    ) -> BibliographyPage:
        after = _decode_cursor(cursor) if cursor else None
        limit = max(1, min(limit, MAX_PAGE))
        with self._uow() as uow:
            root = load_project(uow, project_id).root_relative_path
            record = uow.library.file_record(project_id)
        library_path = record.path if record is not None else LIBRARY_FILE

        entries: list[IndexedEntry] = []
        warnings: list[IndexWarning] = []
        files: list[IndexedFile] = []
        for path in self._bib_paths(root):
            info, result, problem = self._index_file(root, path)
            source = "library" if path == library_path else "project"
            files.append(IndexedFile(info.path, info.entry_count, info.disk_hash, source))
            if problem is not None:
                warnings.append(problem)
            if result is None:
                continue
            warnings.extend(self._parse_warning(path, w) for w in result.warnings)
            for e in result.entries:
                entries.append(
                    IndexedEntry(
                        key=e.key,
                        type=e.type,
                        author=_plain(e, "author"),
                        title=_plain(e, "title"),
                        year=_plain(e, "year") or _plain(e, "date"),
                        path=path,
                        range=e.range,
                        key_range=e.key_range,
                        source=source,
                    )
                )
        warnings.extend(self._duplicate_warnings(entries))

        terms = query.casefold().split()
        if terms:
            entries = [e for e in entries if self._matches(e, terms)]
        entries.sort(key=_sort_key)
        total = len(entries)
        if after is not None:
            entries = [e for e in entries if _sort_key(e) > after]
        page = entries[:limit]
        next_cursor = _encode_cursor(_sort_key(page[-1])) if len(entries) > limit and page else None
        return BibliographyPage(page, warnings[:MAX_WARNINGS], files, total, next_cursor)

    @staticmethod
    def _parse_warning(path: str, warning: ParseWarning) -> IndexWarning:
        return IndexWarning(
            "malformed",
            PARSE_MESSAGES.get(warning.code, "Malformed BibTeX"),
            path,
            range=warning.range,
            line=warning.line,
            reason=warning.code,
        )

    @staticmethod
    def _duplicate_warnings(entries: list[IndexedEntry]) -> list[IndexWarning]:
        """Entries arrive in (path, source) order; every later occurrence of a key (case
        insensitive, as BibTeX does) is reported against the first one. A key defined both in
        the generated ``pliego.bib`` and in a project ``.bib`` is a ``library-conflict``,
        reported on the project file's entry."""
        first: dict[str, IndexedEntry] = {}
        out: list[IndexWarning] = []
        for e in entries:
            original = first.setdefault(e.key.casefold(), e)
            if original is e:
                continue
            if original.source != e.source:
                ours, library = (e, original) if e.source == "project" else (original, e)
                out.append(
                    IndexWarning(
                        "library-conflict",
                        f"Key '{ours.key}' is also defined by the library in {library.path}",
                        ours.path,
                        range=ours.key_range,
                        key=ours.key,
                    )
                )
                continue
            where = original.path if original.path != e.path else "the same file"
            out.append(
                IndexWarning(
                    "duplicate-key",
                    f"Duplicate key '{e.key}' (first defined in {where})",
                    e.path,
                    range=e.key_range,
                    key=e.key,
                )
            )
        return out

    @staticmethod
    def _matches(entry: IndexedEntry, terms: list[str]) -> bool:
        haystack = " ".join(
            part for part in (entry.key, entry.author, entry.title, entry.year, entry.type) if part
        ).casefold()
        return all(term in haystack for term in terms)
