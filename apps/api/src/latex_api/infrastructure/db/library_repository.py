"""SQLAlchemy Core repository of the reference library (ADR-0007 §3)."""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any

from sqlalchemy import Connection, delete, exists, func, insert, select, update
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from latex_api.domain.library import (
    LabelRef,
    LibraryFileRecord,
    ProjectRef,
    Reference,
    ReferenceData,
    ReferenceFile,
    fold,
)

from . import tables as t
from .engine import FOLD_FUNCTION
from .timefmt import from_db, opt_from_db, to_db

_R = t.reference
_PR = t.project_reference
_P = t.project
_RF = t.reference_file
_M = t.reference_mark


def _row_values(data: ReferenceData) -> dict[str, Any]:
    return {
        "citekey": data.citekey,
        "citekey_folded": data.folded,
        "entry_type": data.entry_type,
        "fields": json.dumps([list(f) for f in data.fields], ensure_ascii=False),
        "doi": data.doi,
        "title": data.title,
        "author": data.author,
        "year": data.year,
    }


def _labels(raw: str) -> tuple[LabelRef, ...]:
    return tuple(
        sorted((LabelRef(*x) for x in json.loads(raw)), key=lambda x: (fold(x.name), x.id))
    )


class SqlLibraryRepository:
    def __init__(self, conn: Connection) -> None:
        self._c = conn

    def _query(self):  # type: ignore[no-untyped-def]
        # The names travel with each row, so listing the library stays one query.
        projects = (
            select(func.json_group_array(func.json_array(_P.c.id, _P.c.display_name)))
            .where(_PR.c.reference_id == _R.c.id, _P.c.id == _PR.c.project_id)
            .correlate(_R)
            .scalar_subquery()
            .label("projects")
        )
        collections = (
            select(func.json_group_array(func.json_array(t.collection.c.id, t.collection.c.name)))
            .where(
                t.reference_collection.c.reference_id == _R.c.id,
                t.collection.c.id == t.reference_collection.c.collection_id,
            )
            .correlate(_R)
            .scalar_subquery()
            .label("collections")
        )
        tags = (
            select(func.json_group_array(func.json_array(t.tag.c.id, t.tag.c.name, t.tag.c.color)))
            .where(
                t.reference_tag.c.reference_id == _R.c.id,
                t.tag.c.id == t.reference_tag.c.tag_id,
            )
            .correlate(_R)
            .scalar_subquery()
            .label("tags")
        )
        return select(
            _R,
            projects,
            collections,
            tags,
            _M.c.favorite,
            _M.c.reading_state,
            _RF.c.original_name.label("file_name"),
            _RF.c.size_bytes.label("file_size"),
            _RF.c.added_at.label("file_added_at"),
            _RF.c.expires_at.label("file_expires_at"),
        ).select_from(
            _R.outerjoin(_RF, _RF.c.reference_id == _R.c.id).outerjoin(
                _M, _M.c.reference_id == _R.c.id
            )
        )

    @staticmethod
    def _to_entity(row: Any) -> Reference:
        m = row._mapping
        fields = tuple((str(n), str(v)) for n, v in json.loads(m["fields"]))
        projects = [ProjectRef(id_, name) for id_, name in json.loads(m["projects"])]
        return Reference(
            id=m["id"],
            data=ReferenceData(
                citekey=m["citekey"],
                entry_type=m["entry_type"],
                fields=fields,
                doi=m["doi"],
                author=m["author"],
                title=m["title"],
                year=m["year"],
            ),
            created_at=from_db(m["created_at"]),
            updated_at=from_db(m["updated_at"]),
            projects=tuple(sorted(projects, key=lambda p: (p.display_name.lower(), p.id))),
            file=None
            if m["file_name"] is None
            else ReferenceFile(
                original_name=m["file_name"],
                size_bytes=int(m["file_size"]),
                added_at=from_db(m["file_added_at"]),
                expires_at=from_db(m["file_expires_at"]),
            ),
            collections=_labels(m["collections"]),
            tags=_labels(m["tags"]),
            favorite=bool(m["favorite"]),
            reading_state=m["reading_state"] or "unread",
        )

    def _many(self, q: Any) -> list[Reference]:
        return [self._to_entity(r) for r in self._c.execute(q)]

    # -- queries ---------------------------------------------------------------------------

    def get(self, reference_id: str) -> Reference | None:
        row = self._c.execute(self._query().where(_R.c.id == reference_id)).first()
        return None if row is None else self._to_entity(row)

    def get_many(self, reference_ids: Sequence[str]) -> Sequence[Reference]:
        if not reference_ids:
            return []
        return self._many(self._query().where(_R.c.id.in_(list(reference_ids))))

    def find_by_citekey(self, citekey: str) -> Reference | None:
        found = self.find_by_citekeys([citekey])
        return found[0] if found else None

    def find_by_citekeys(self, citekeys: Sequence[str]) -> Sequence[Reference]:
        folded = sorted({fold(k) for k in citekeys})
        out: list[Reference] = []
        for i in range(0, len(folded), 500):  # stay below SQLite's variable limit
            out.extend(
                self._many(self._query().where(_R.c.citekey_folded.in_(folded[i : i + 500])))
            )
        return out

    def find_by_dois(self, dois: Sequence[str]) -> Sequence[Reference]:
        wanted = sorted({d for d in dois if d})
        out: list[Reference] = []
        for i in range(0, len(wanted), 500):
            out.extend(self._many(self._query().where(_R.c.doi.in_(wanted[i : i + 500]))))
        return out

    def _filtered(self, q: Any, *, terms: Sequence[str], project_id: str | None) -> Any:
        if project_id is not None:
            q = q.where(
                exists().where(_PR.c.project_id == project_id, _PR.c.reference_id == _R.c.id)
            )
        if terms:
            haystack = getattr(func, FOLD_FUNCTION)(
                _R.c.citekey
                + " "
                + func.coalesce(_R.c.author, "")
                + " "
                + func.coalesce(_R.c.title, "")
                + " "
                + func.coalesce(_R.c.year, "")
                + " "
                + _R.c.entry_type
                + " "
                + func.coalesce(_R.c.doi, "")
            )
            for term in terms:
                q = q.where(func.instr(haystack, term) > 0)
        return q

    def search(
        self,
        *,
        terms: Sequence[str],
        project_id: str | None,
        after: str | None,
        limit: int,
    ) -> tuple[Sequence[Reference], int]:
        base = self._filtered(self._query(), terms=terms, project_id=project_id)
        total = self._c.execute(select(func.count()).select_from(base.subquery())).scalar_one()
        q = base
        if after is not None:
            q = q.where(_R.c.citekey_folded > after)
        q = q.order_by(_R.c.citekey_folded).limit(limit)
        return self._many(q), int(total)

    def all(self, *, project_id: str | None = None) -> Sequence[Reference]:
        q = self._filtered(self._query(), terms=(), project_id=project_id)
        return self._many(q.order_by(_R.c.citekey_folded))

    def projects_using(self, reference_ids: Sequence[str]) -> Sequence[str]:
        ids = sorted(set(reference_ids))
        found: set[str] = set()
        for i in range(0, len(ids), 500):
            rows = self._c.execute(
                select(_PR.c.project_id).where(_PR.c.reference_id.in_(ids[i : i + 500]))
            )
            found.update(r.project_id for r in rows)
        return sorted(found)

    def usage_count(self, project_id: str) -> int:
        q = select(func.count()).where(_PR.c.project_id == project_id)
        return int(self._c.execute(q).scalar_one())

    # -- commands --------------------------------------------------------------------------

    def add(self, reference: Reference) -> None:
        self._c.execute(
            insert(_R).values(
                id=reference.id,
                created_at=to_db(reference.created_at),
                updated_at=to_db(reference.updated_at),
                **_row_values(reference.data),
            )
        )

    def replace(self, reference_id: str, data: ReferenceData, at: datetime) -> None:
        self._c.execute(
            update(_R)
            .where(_R.c.id == reference_id)
            .values(updated_at=to_db(at), **_row_values(data))
        )

    def delete(self, reference_id: str) -> bool:
        res = self._c.execute(delete(_R).where(_R.c.id == reference_id))
        return res.rowcount == 1

    def add_usage(self, project_id: str, reference_id: str, at: datetime) -> bool:
        stmt = (
            sqlite_insert(_PR)
            .values(project_id=project_id, reference_id=reference_id, added_at=to_db(at))
            .on_conflict_do_nothing(index_elements=["project_id", "reference_id"])
        )
        return self._c.execute(stmt).rowcount == 1

    def remove_usage(self, project_id: str, reference_id: str) -> bool:
        res = self._c.execute(
            delete(_PR).where(_PR.c.project_id == project_id, _PR.c.reference_id == reference_id)
        )
        return res.rowcount == 1

    # -- temporary PDFs ------------------------------------------------------------------------

    def save_file(self, reference_id: str, file: ReferenceFile) -> None:
        values = {
            "original_name": file.original_name,
            "size_bytes": file.size_bytes,
            "added_at": to_db(file.added_at),
            "expires_at": to_db(file.expires_at),
        }
        stmt = sqlite_insert(_RF).values(reference_id=reference_id, **values)
        self._c.execute(stmt.on_conflict_do_update(index_elements=["reference_id"], set_=values))

    def renew_file(self, reference_id: str, expires_at: datetime) -> None:
        self._c.execute(
            update(_RF)
            .where(_RF.c.reference_id == reference_id)
            .values(expires_at=to_db(expires_at))
        )

    def delete_files(self, reference_ids: Sequence[str] | None) -> None:
        if reference_ids is None:
            self._c.execute(delete(_RF))
            return
        for i in range(0, len(reference_ids), 500):
            chunk = list(reference_ids[i : i + 500])
            self._c.execute(delete(_RF).where(_RF.c.reference_id.in_(chunk)))

    def file_expirations(self) -> Mapping[str, datetime]:
        rows = self._c.execute(select(_RF.c.reference_id, _RF.c.expires_at))
        return {r.reference_id: from_db(r.expires_at) for r in rows}

    # -- generated file ownership ------------------------------------------------------------

    def file_record(self, project_id: str) -> LibraryFileRecord | None:
        f = t.project_library_file
        row = self._c.execute(select(f).where(f.c.project_id == project_id)).first()
        if row is None:
            return None
        return LibraryFileRecord(
            project_id=row.project_id,
            path=row.path,
            generated_hash=row.generated_hash,
            generated_at=opt_from_db(row.generated_at),
        )

    def save_file_record(self, record: LibraryFileRecord) -> None:
        values = {
            "path": record.path,
            "generated_hash": record.generated_hash,
            "generated_at": to_db(record.generated_at) if record.generated_at else None,
        }
        stmt = sqlite_insert(t.project_library_file).values(project_id=record.project_id, **values)
        self._c.execute(stmt.on_conflict_do_update(index_elements=["project_id"], set_=values))
