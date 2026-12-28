"""Temporary PDFs of library references on disk: ``<dir>/<referenceId>.pdf`` (ADR-0014)."""

from __future__ import annotations

import os
import re
import time
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import BinaryIO

from latex_api.domain.errors import InvalidInput, PayloadTooLarge
from latex_api.domain.library import StagedPdf

_NAME = re.compile(r"^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.pdf$")
_PART = re.compile(r"^\.[0-9a-f]{32}\.part$")
_CHUNK = 1024 * 1024
#: The header may be preceded by a few bytes; readers look for it in the first 1024.
_HEADER_WINDOW = 1024
_STALE_PART_SECONDS = 3600


class LocalReferenceFileStore:
    def __init__(self, directory: Path, *, max_bytes: int) -> None:
        self._dir = directory
        self._max = max_bytes

    def path(self, reference_id: str) -> Path:
        # Never build a path from anything but a parsed UUID.
        return self._dir / f"{uuid.UUID(reference_id)}.pdf"

    @contextmanager
    def stage(self, source: BinaryIO) -> Iterator[StagedPdf]:
        """Copy an upload next to its destination, checking that it is a PDF within the limit.
        What is not published with :meth:`publish` is removed on exit."""
        self._dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        part = self._dir / f".{uuid.uuid4().hex}.part"
        try:
            size = 0
            fd = os.open(part, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "wb") as out:
                while chunk := source.read(_CHUNK):
                    if size == 0 and b"%PDF-" not in chunk[:_HEADER_WINDOW]:
                        raise InvalidInput("The file is not a PDF", code="REFERENCE_FILE_NOT_PDF")
                    size += len(chunk)
                    if size > self._max:
                        raise PayloadTooLarge(
                            f"PDFs are limited to {self._max // _CHUNK} MiB",
                            code="REFERENCE_FILE_TOO_LARGE",
                        )
                    out.write(chunk)
            if size == 0:
                raise InvalidInput("The file is empty", code="REFERENCE_FILE_NOT_PDF")
            yield StagedPdf(part, size)
        finally:
            part.unlink(missing_ok=True)

    def publish(self, staged: StagedPdf, reference_id: str) -> None:
        os.replace(staged.path, self.path(reference_id))

    def delete(self, reference_id: str) -> None:
        self.path(reference_id).unlink(missing_ok=True)

    def ids(self) -> set[str]:
        """Reference ids with a PDF on disk; anything else in the directory is ignored."""
        if not self._dir.is_dir():
            return set()
        return {m.group(1) for entry in self._dir.iterdir() if (m := _NAME.match(entry.name))}

    def delete_stale_parts(self) -> None:
        """Uploads cut short by a crash."""
        if not self._dir.is_dir():
            return
        limit = time.time() - _STALE_PART_SECONDS
        for entry in self._dir.iterdir():
            if _PART.match(entry.name) and entry.stat().st_mtime < limit:
                entry.unlink(missing_ok=True)
