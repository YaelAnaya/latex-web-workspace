"""Temporary PDFs of library references (ADR-0014): one per reference, deleted when unused.

The reference is what lasts; its PDF is a reading copy that expires ``ttl`` after it was last
opened. Files are published and deleted inside a write transaction, so the sweep never takes an
upload in progress for an orphan.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from typing import BinaryIO

from latex_api.domain.errors import NotFound
from latex_api.domain.library import Reference, ReferenceFile, ReferenceFileStore
from latex_api.domain.ports import Clock, UnitOfWork, UnitOfWorkFactory

from .context import CallContext
from .guard import Guard

NAME_MAX = 255
#: Opening a PDF reads it in several requests; its expiry is moved at most once a day.
_RENEW_AFTER = timedelta(days=1)


@dataclass(frozen=True, slots=True)
class OpenPdf:
    path: Path
    filename: str


class ReferenceFileService:
    def __init__(
        self,
        *,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        guard: Guard,
        store: ReferenceFileStore,
        ttl: timedelta,
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._guard = guard
        self._store = store
        self._ttl = ttl

    def save(
        self, ctx: CallContext, reference_id: str, *, name: str | None, source: BinaryIO
    ) -> Reference:
        """Attach a PDF to the reference, replacing the one it had."""
        self._guard.require_human(ctx, action="library.file.save")
        with self._uow() as uow:
            self._load(uow, reference_id)  # refuse before copying the upload
        with self._store.stage(source) as staged, self._uow(write=True) as uow:
            ref = self._load(uow, reference_id)
            now = self._clock.now()
            file = ReferenceFile(
                original_name=(name or f"{ref.data.citekey}.pdf")[-NAME_MAX:],
                size_bytes=staged.size,
                added_at=now,
                expires_at=now + self._ttl,
            )
            uow.library.save_file(reference_id, file)
            self._guard.record(
                uow,
                ctx,
                action="library.file.save",
                metadata={"id": reference_id, "citekey": ref.data.citekey, "bytes": staged.size},
            )
            self._store.publish(staged, reference_id)
            uow.commit()
            return self._load(uow, reference_id)

    def open(self, ctx: CallContext, reference_id: str) -> OpenPdf:
        """The PDF to read; opening it postpones its expiry."""
        with self._uow() as uow:
            ref = self._load(uow, reference_id)
        path = self._store.path(reference_id)
        if ref.file is None or not path.is_file():
            if ref.file is not None:  # deleted outside Pliego, or a restored database
                self._forget_missing(reference_id)
            raise NotFound("This reference has no PDF", code="REFERENCE_FILE_NOT_FOUND")
        expires_at = self._clock.now() + self._ttl
        if expires_at - ref.file.expires_at >= _RENEW_AFTER:
            with self._uow(write=True) as uow:
                uow.library.renew_file(reference_id, expires_at)
                uow.commit()
        return OpenPdf(path, f"{ref.data.citekey}.pdf")

    def remove(self, ctx: CallContext, reference_id: str) -> None:
        """Idempotent: delete the PDF, keep the reference."""
        self._guard.require_human(ctx, action="library.file.delete")
        with self._uow(write=True) as uow:
            ref = self._load(uow, reference_id)
            uow.library.delete_files([reference_id])
            if ref.file is not None:
                self._guard.record(
                    uow,
                    ctx,
                    action="library.file.delete",
                    metadata={"id": reference_id, "citekey": ref.data.citekey},
                )
            self._store.delete(reference_id)
            uow.commit()

    def remove_all(self, ctx: CallContext) -> None:
        self._guard.require_human(ctx, action="library.file.clear")
        with self._uow(write=True) as uow:
            count = len(uow.library.file_expirations())
            uow.library.delete_files(None)
            for reference_id in self._store.ids():
                self._store.delete(reference_id)
            self._guard.record(uow, ctx, action="library.file.clear", metadata={"count": count})
            uow.commit()

    def sweep(self) -> int:
        """Delete expired PDFs, rows without their file and files without a row; returns how
        many PDFs expired."""
        now = self._clock.now()
        with self._uow(write=True) as uow:
            rows = uow.library.file_expirations()
            on_disk = self._store.ids()
            expired = {i for i, at in rows.items() if at <= now}
            gone = expired | (rows.keys() - on_disk)
            if gone:
                uow.library.delete_files(sorted(gone))
            for reference_id in on_disk - (rows.keys() - expired):
                self._store.delete(reference_id)
            uow.commit()
        self._store.delete_stale_parts()
        return len(expired)

    def _forget_missing(self, reference_id: str) -> None:
        with self._uow(write=True) as uow:
            if not self._store.path(reference_id).is_file():
                uow.library.delete_files([reference_id])
                uow.commit()

    @staticmethod
    def _load(uow: UnitOfWork, reference_id: str) -> Reference:
        ref = uow.library.get(reference_id)
        if ref is None:
            raise NotFound("Reference not found", code="REFERENCE_NOT_FOUND")
        return ref
