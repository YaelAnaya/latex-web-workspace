"""Reference library use cases (ADR-0007 §3): CRUD, search, import/export and project usage.

Writes are human-only (``HUMAN_REQUIRED`` for agents) and audited; reads are open to every
client. Every change that affects what a project uses (usage, replacing or deleting a used
reference, imports that replace references) regenerates that project's ``pliego.bib`` *after*
the database commit, through :class:`~.library_file_service.LibraryFileService`, and publishes
``project.changed`` with ``change: "library"``.
"""

from __future__ import annotations

import base64
import json
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from latex_api.domain.errors import Conflict, InvalidInput, NotFound, PayloadTooLarge
from latex_api.domain.library import (
    BATCH_MAX,
    IMPORT_MAX_BYTES,
    IMPORT_MAX_ENTRIES,
    ProjectRef,
    Reference,
    ReferenceData,
    ReferenceFileStore,
    fold,
)
from latex_api.domain.ports import Clock, EventPublisher, UnitOfWork, UnitOfWorkFactory

from .context import CallContext
from .guard import Guard
from .library_bibtex import (
    BibtexWarning,
    Parse,
    ParsedBibtex,
    Serialize,
    parse_references,
    serialize,
)
from .library_file_service import LibraryFileService
from .pending_edits import load_project

MAX_PAGE = 200


@dataclass(frozen=True, slots=True)
class ReferencePage:
    items: list[Reference]
    total: int
    next_cursor: str | None


@dataclass(frozen=True, slots=True)
class ReferenceDetail:
    reference: Reference
    projects: list[ProjectRef]


@dataclass(frozen=True, slots=True)
class ImportItem:
    data: ReferenceData
    status: str  # new | identical | conflict
    existing_id: str | None = None
    reason: str | None = None  # citekey | doi
    in_payload: bool = False  # conflict with an earlier entry of the same payload


@dataclass(frozen=True, slots=True)
class ImportPreview:
    items: list[ImportItem]
    warnings: list[BibtexWarning]


@dataclass(frozen=True, slots=True)
class ImportResult:
    created: int
    replaced: int
    skipped: int


def _encode_cursor(folded: str) -> str:
    raw = json.dumps([folded], ensure_ascii=False).encode("utf-8")
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _decode_cursor(cursor: str) -> str:
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4))
        (folded,) = json.loads(raw.decode("utf-8"))
        if not isinstance(folded, str):
            raise ValueError
    except (ValueError, TypeError, UnicodeDecodeError) as exc:
        raise InvalidInput("Invalid cursor", code="CURSOR_INVALID") from exc
    return folded


def classify(
    references: Sequence[ReferenceData],
    by_key: Mapping[str, Reference],
    by_doi: Mapping[str, Reference],
) -> tuple[list[ImportItem], list[BibtexWarning]]:
    """Status of each parsed entry against the library and the earlier entries of the payload.

    identical = same citekey and same normalised content; conflict = same citekey (ignoring case)
    with other content, or a DOI that belongs to a reference with another citekey. A citekey or
    DOI repeated inside the payload is a conflict without ``existing_id`` (always skipped)."""
    items: list[ImportItem] = []
    warnings: list[BibtexWarning] = []
    seen_keys: dict[str, str] = {}
    seen_dois: set[str] = set()
    for data in references:
        folded = data.folded
        if folded in seen_keys:
            items.append(ImportItem(data, "conflict", reason="citekey", in_payload=True))
            warnings.append(
                BibtexWarning(
                    "duplicate-key",
                    f"Duplicate key '{data.citekey}' (first defined as '{seen_keys[folded]}')",
                    key=data.citekey,
                )
            )
            continue
        seen_keys[folded] = data.citekey
        existing = by_key.get(folded)
        if existing is not None:
            same = (
                existing.data.citekey == data.citekey
                and existing.data.content_key() == data.content_key()
            )
            status = "identical" if same else "conflict"
            items.append(ImportItem(data, status, existing.id, None if same else "citekey"))
        elif data.doi is not None and data.doi in by_doi:
            items.append(ImportItem(data, "conflict", by_doi[data.doi].id, "doi"))
        elif data.doi is not None and data.doi in seen_dois:
            items.append(ImportItem(data, "conflict", reason="doi", in_payload=True))
        else:
            items.append(ImportItem(data, "new"))
        if data.doi is not None:
            seen_dois.add(data.doi)
    return items, warnings


class LibraryService:
    def __init__(
        self,
        *,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        guard: Guard,
        events: EventPublisher,
        files: LibraryFileService,
        pdfs: ReferenceFileStore,
        parse: Parse,
        serialize: Serialize,
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._guard = guard
        self._events = events
        self._files = files
        self._pdfs = pdfs
        self._parse = parse
        self._serialize = serialize

    # -- queries -----------------------------------------------------------------------------

    def search(
        self,
        ctx: CallContext,
        *,
        query: str = "",
        project_id: str | None = None,
        cursor: str | None = None,
        limit: int = 50,
    ) -> ReferencePage:
        """Case-insensitive AND of the query terms over citekey/author/title/year/type/doi,
        sorted by citekey; ``project_id`` keeps the references that project uses."""
        after = _decode_cursor(cursor) if cursor else None
        limit = max(1, min(limit, MAX_PAGE))
        terms = [fold(t) for t in query.split()]
        with self._uow() as uow:
            if project_id is not None:
                load_project(uow, project_id)
            items, total = uow.library.search(
                terms=terms, project_id=project_id, after=after, limit=limit + 1
            )
        page = list(items[:limit])
        has_more = len(items) > limit
        next_cursor = _encode_cursor(page[-1].data.folded) if has_more and page else None
        return ReferencePage(page, total, next_cursor)

    def get(self, ctx: CallContext, reference_id: str) -> ReferenceDetail:
        with self._uow() as uow:
            ref = self._load(uow, reference_id)
            projects = list(uow.library.project_refs(reference_id))
        return ReferenceDetail(ref, projects)

    def export(
        self,
        ctx: CallContext,
        *,
        project_id: str | None = None,
        reference_ids: Sequence[str] | None = None,
    ) -> str:
        """BibTeX of the whole library, of the references a project uses and/or of the given
        ids (unknown ids are ignored), sorted by citekey."""
        with self._uow() as uow:
            if project_id is not None:
                load_project(uow, project_id)
            refs = list(uow.library.all(project_id=project_id))
        if reference_ids:
            wanted = set(reference_ids)
            refs = [r for r in refs if r.id in wanted]
        return serialize((r.data for r in refs), self._serialize)

    # -- references ------------------------------------------------------------------------

    def create(self, ctx: CallContext, bibtex: str) -> Reference:
        self._guard.require_human(ctx, action="library.reference.create")
        data = self._single(bibtex)
        now = self._clock.now()
        reference = Reference(id=str(uuid.uuid4()), data=data, created_at=now, updated_at=now)
        with self._uow(write=True) as uow:
            self._ensure_free(uow, data.citekey)
            uow.library.add(reference)
            self._guard.record(
                uow,
                ctx,
                action="library.reference.create",
                metadata={"id": reference.id, "citekey": data.citekey},
            )
            uow.commit()
            return self._load(uow, reference.id)

    def replace(self, ctx: CallContext, reference_id: str, bibtex: str) -> Reference:
        """Replace the entry (the citekey may change if the new one is free)."""
        self._guard.require_human(ctx, action="library.reference.update")
        data = self._single(bibtex)
        with self._uow(write=True) as uow:
            current = self._load(uow, reference_id)
            self._ensure_free(uow, data.citekey, ignore=reference_id)
            uow.library.replace(reference_id, data, self._clock.now())
            affected = list(uow.library.projects_using([reference_id]))
            self._guard.record(
                uow,
                ctx,
                action="library.reference.update",
                metadata={
                    "id": reference_id,
                    "citekey": data.citekey,
                    "from": current.data.citekey,
                },
            )
            uow.commit()
            reference = self._load(uow, reference_id)
        self.regenerate(ctx, affected)
        return reference

    def delete(self, ctx: CallContext, reference_id: str) -> None:
        """Delete the reference, its usages and its PDF; affected projects are regenerated."""
        self._guard.require_human(ctx, action="library.reference.delete")
        with self._uow(write=True) as uow:
            current = self._load(uow, reference_id)
            affected = list(uow.library.projects_using([reference_id]))
            uow.library.delete(reference_id)
            self._guard.record(
                uow,
                ctx,
                action="library.reference.delete",
                metadata={
                    "id": reference_id,
                    "citekey": current.data.citekey,
                    "projects": len(affected),
                },
            )
            uow.commit()
        self._pdfs.delete(reference_id)
        self.regenerate(ctx, affected)

    # -- import --------------------------------------------------------------------------------

    def preview_import(self, ctx: CallContext, bibtex: str) -> ImportPreview:
        parsed = self._parse_import(bibtex)
        with self._uow() as uow:
            items, warnings = self._classify(uow, parsed)
        return ImportPreview(items, parsed.warnings + warnings)

    def import_bibtex(
        self, ctx: CallContext, bibtex: str, resolutions: Mapping[str, str]
    ) -> ImportResult:
        """All or nothing. New entries are created; identical entries, duplicates inside the
        payload and invalid entries are skipped; conflicts are skipped unless their citekey is
        resolved with ``replace``, which overwrites the existing reference."""
        self._guard.require_human(ctx, action="library.import")
        parsed = self._parse_import(bibtex)
        choices = {fold(k): v for k, v in resolutions.items()}
        created = replaced = 0
        skipped = parsed.entry_count - len(parsed.references)  # invalid entries
        replaced_ids: list[str] = []
        now = self._clock.now()
        with self._uow(write=True) as uow:
            items, _ = self._classify(uow, parsed)
            for item in items:
                if item.status == "new":
                    reference = Reference(str(uuid.uuid4()), item.data, now, now)
                    uow.library.add(reference)
                    created += 1
                elif (
                    item.status == "conflict"
                    and item.existing_id is not None
                    and item.existing_id not in replaced_ids
                    and choices.get(item.data.folded) == "replace"
                ):
                    uow.library.replace(item.existing_id, item.data, now)
                    replaced_ids.append(item.existing_id)
                    replaced += 1
                else:
                    skipped += 1
            affected = list(uow.library.projects_using(replaced_ids))
            self._guard.record(
                uow,
                ctx,
                action="library.import",
                metadata={"created": created, "replaced": replaced, "skipped": skipped},
            )
            uow.commit()
        self.regenerate(ctx, affected)
        return ImportResult(created, replaced, skipped)

    # -- usage -----------------------------------------------------------------------------------

    def set_usage(
        self, ctx: CallContext, project_id: str, reference_id: str, *, used: bool
    ) -> Reference:
        """Idempotent: use (or stop using) one reference in a project."""
        action = "library.usage.add" if used else "library.usage.remove"
        self._guard.require_human(ctx, action=action, project_id=project_id)
        with self._uow(write=True) as uow:
            load_project(uow, project_id)
            ref = self._load(uow, reference_id)
            changed = self.apply_usage(uow, ctx, project_id, ref, used=used)
            uow.commit()
            reference = self._load(uow, reference_id)
        if changed:
            self.regenerate(ctx, [project_id])
        return reference

    def set_usage_batch(
        self, ctx: CallContext, reference_ids: Sequence[str], project_id: str, *, used: bool
    ) -> list[Reference]:
        """All or nothing: an unknown project or reference changes nothing."""
        action = "library.usage.add" if used else "library.usage.remove"
        self._guard.require_human(ctx, action=action, project_id=project_id)
        ids = list(reference_ids)
        if not 1 <= len(ids) <= BATCH_MAX:
            raise InvalidInput(
                f"referenceIds must have between 1 and {BATCH_MAX} items",
                code="BATCH_SIZE_INVALID",
            )
        if len(set(ids)) != len(ids):
            raise InvalidInput("referenceIds must be unique", code="BATCH_DUPLICATE_IDS")
        changed = False
        with self._uow(write=True) as uow:
            load_project(uow, project_id)
            found = {r.id: r for r in uow.library.get_many(ids)}
            if len(found) != len(ids):
                raise NotFound("Reference not found", code="REFERENCE_NOT_FOUND")
            for reference_id in ids:
                ref = found[reference_id]
                changed |= self.apply_usage(uow, ctx, project_id, ref, used=used)
            uow.commit()
            fresh = {r.id: r for r in uow.library.get_many(ids)}
        if changed:
            self.regenerate(ctx, [project_id])
        return [fresh[i] for i in ids]

    def apply_usage(
        self, uow: UnitOfWork, ctx: CallContext, project_id: str, ref: Reference, *, used: bool
    ) -> bool:
        """Inside the caller's transaction; ``True`` when ``pliego.bib`` has to be regenerated."""
        if used:
            changed = uow.library.add_usage(project_id, ref.id, self._clock.now())
        else:
            changed = uow.library.remove_usage(project_id, ref.id)
        if changed:
            self._guard.record(
                uow,
                ctx,
                action="library.usage.add" if used else "library.usage.remove",
                project_id=project_id,
                metadata={"referenceId": ref.id, "citekey": ref.data.citekey},
            )
        return changed

    def parse_entry(self, bibtex: str) -> ReferenceData:
        """Exactly one valid entry (422 otherwise), as ``create`` would read it."""
        return self._single(bibtex)

    # -- helpers -------------------------------------------------------------------------------

    def regenerate(self, ctx: CallContext, project_ids: Sequence[str]) -> None:
        """Write ``pliego.bib`` of these projects and announce it; call it after the commit."""
        self._files.sync(ctx, project_ids)
        for project_id in dict.fromkeys(project_ids):
            self._events.publish(project_id, "project.changed", {"change": "library"})

    def _single(self, bibtex: str) -> ReferenceData:
        """Exactly one well-formed entry within the limits."""
        self._check_size(bibtex)
        parsed = parse_references(bibtex, self._parse)
        malformed = next((w for w in parsed.warnings if w.kind == "malformed"), None)
        if malformed is not None:
            raise InvalidInput(
                f"{malformed.message} (line {malformed.line})", code="REFERENCE_BIBTEX_INVALID"
            )
        if parsed.entry_count != 1:
            raise InvalidInput(
                f"Expected exactly one BibTeX entry, found {parsed.entry_count}",
                code="REFERENCE_BIBTEX_INVALID",
            )
        if not parsed.references:  # the one entry exceeds a limit
            raise InvalidInput(parsed.warnings[0].message, code="REFERENCE_INVALID")
        return parsed.references[0]

    @staticmethod
    def _check_size(bibtex: str) -> None:
        if len(bibtex.encode("utf-8", errors="surrogatepass")) > IMPORT_MAX_BYTES:
            raise PayloadTooLarge(
                f"BibTeX payloads are limited to {IMPORT_MAX_BYTES // (1024 * 1024)} MiB",
                code="LIBRARY_IMPORT_TOO_LARGE",
            )

    def _parse_import(self, bibtex: str) -> ParsedBibtex:
        self._check_size(bibtex)
        parsed = parse_references(bibtex, self._parse)
        if parsed.entry_count > IMPORT_MAX_ENTRIES:
            raise PayloadTooLarge(
                f"An import is limited to {IMPORT_MAX_ENTRIES} entries",
                code="LIBRARY_IMPORT_TOO_LARGE",
            )
        return parsed

    @staticmethod
    def _classify(
        uow: UnitOfWork, parsed: ParsedBibtex
    ) -> tuple[list[ImportItem], list[BibtexWarning]]:
        refs = parsed.references
        by_key = {r.data.folded: r for r in uow.library.find_by_citekeys([d.citekey for d in refs])}
        dois = [d.doi for d in refs if d.doi is not None]
        by_doi: dict[str, Reference] = {}
        for r in uow.library.find_by_dois(dois):
            if r.data.doi is not None:
                by_doi.setdefault(r.data.doi, r)
        return classify(refs, by_key, by_doi)

    @staticmethod
    def _ensure_free(uow: UnitOfWork, citekey: str, ignore: str | None = None) -> None:
        existing = uow.library.find_by_citekey(citekey)
        if existing is not None and existing.id != ignore:
            raise Conflict(
                f"The library already has a reference with the key '{existing.data.citekey}'",
                code="REFERENCE_CITEKEY_TAKEN",
                extensions={"existingId": existing.id},
            )

    @staticmethod
    def _load(uow: UnitOfWork, reference_id: str) -> Reference:
        ref = uow.library.get(reference_id)
        if ref is None:
            raise NotFound("Reference not found", code="REFERENCE_NOT_FOUND")
        return ref


__all__: Sequence[str] = ["LibraryService", "classify"]
