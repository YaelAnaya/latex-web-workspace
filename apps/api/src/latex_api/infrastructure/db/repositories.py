"""SQLAlchemy Core repositories and unit of work."""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any, Self

from sqlalchemy import Connection, Engine, and_, delete, exists, func, insert, or_, select, update
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from latex_api.domain.ports import (
    AuditRepository,
    ProjectRepository,
    SpaceRepository,
    UnitOfWork,
)
from latex_api.domain.projects import Engine as TexEngine
from latex_api.domain.projects import Project, ProjectSettings, ProjectStatus
from latex_api.domain.spaces import Space

from . import tables as t
from .build_repository import SqlBuildRepository
from .editor_repositories import SqlDraftRepository, SqlLeaseRepository, SqlSessionRepository
from .library_repository import SqlLibraryRepository
from .organisation_repository import SqlOrganisationRepository
from .patch_repository import SqlActivityRepository, SqlProposalRepository
from .reading_repository import SqlAnnotationRepository, SqlFindingRepository
from .reference_proposal_repository import SqlReferenceProposalRepository
from .research_session_repository import SqlResearchSessionRepository
from .timefmt import from_db, to_db


class SqlProjectRepository:
    def __init__(self, conn: Connection) -> None:
        self._c = conn

    def _query(self):  # type: ignore[no-untyped-def]
        wp = t.space_project
        space_id = (
            select(wp.c.space_id)
            .where(wp.c.project_id == t.project.c.id)
            .limit(1)
            .scalar_subquery()
            .label("space_id")
        )
        return (
            select(
                t.project,
                t.project_settings,
                t.project_lifecycle.c.archived_at,
                t.project_lifecycle.c.trashed_at,
                space_id,
            )
            .join(
                t.project_settings, t.project_settings.c.project_id == t.project.c.id, isouter=True
            )
            .join(
                t.project_lifecycle,
                t.project_lifecycle.c.project_id == t.project.c.id,
                isouter=True,
            )
        )

    @staticmethod
    def _to_entity(row: Any) -> Project:
        m = row._mapping
        settings = ProjectSettings(
            root_tex=m["root_tex"],
            engine=TexEngine(m["engine"] or "pdflatex"),
            auto_build=bool(m["auto_build"] or 0),
            auto_save=bool(m["auto_save"] or 0),
            debounce_ms=m["debounce_ms"] if m["debounce_ms"] is not None else 800,
            timeout_seconds=m["timeout_seconds"] if m["timeout_seconds"] is not None else 120,
        )
        return Project(
            id=m["id"],
            root_relative_path=m["root_relative_path"],
            root_key=m["root_key"],
            display_name=m["display_name"],
            trusted=bool(m["trusted"]),
            created_at=from_db(m["created_at"]),
            last_opened_at=from_db(m["last_opened_at"]),
            settings=settings,
            archived_at=from_db(m["archived_at"]) if m["archived_at"] else None,
            trashed_at=from_db(m["trashed_at"]) if m["trashed_at"] else None,
            space_id=m["space_id"],
        )

    def get(self, project_id: str) -> Project | None:
        row = self._c.execute(self._query().where(t.project.c.id == project_id)).first()
        return None if row is None else self._to_entity(row)

    def list(
        self,
        *,
        limit: int,
        after: tuple[datetime, str] | None,
        status: ProjectStatus = ProjectStatus.ALL,
        space_id: str | None = None,
        unassigned: bool = False,
    ) -> Sequence[Project]:
        q = self._query()
        lc = t.project_lifecycle.c
        if status is ProjectStatus.ACTIVE:
            q = q.where(lc.archived_at.is_(None), lc.trashed_at.is_(None))
        elif status is ProjectStatus.ARCHIVED:
            q = q.where(lc.archived_at.is_not(None), lc.trashed_at.is_(None))
        elif status is ProjectStatus.TRASHED:
            q = q.where(lc.trashed_at.is_not(None))
        wp = t.space_project.c
        if space_id is not None:
            q = q.where(exists().where(wp.space_id == space_id, wp.project_id == t.project.c.id))
        elif unassigned:
            q = q.where(~exists().where(wp.project_id == t.project.c.id))
        if after is not None:
            created, pid = to_db(after[0]), after[1]
            q = q.where(
                or_(
                    t.project.c.created_at > created,
                    and_(t.project.c.created_at == created, t.project.c.id > pid),
                )
            )
        q = q.order_by(t.project.c.created_at, t.project.c.id).limit(limit)
        return [self._to_entity(r) for r in self._c.execute(q)]

    def get_many(self, project_ids: Sequence[str]) -> Sequence[Project]:
        if not project_ids:
            return []
        q = self._query().where(t.project.c.id.in_(project_ids))
        return [self._to_entity(r) for r in self._c.execute(q)]

    def all_root_keys(self) -> Mapping[str, str]:
        rows = self._c.execute(select(t.project.c.root_key, t.project.c.id))
        return {r.root_key: r.id for r in rows}

    def add(self, project: Project) -> None:
        self._c.execute(
            insert(t.project).values(
                id=project.id,
                root_relative_path=project.root_relative_path,
                root_key=project.root_key,
                display_name=project.display_name,
                trusted=int(project.trusted),
                created_at=to_db(project.created_at),
                last_opened_at=to_db(project.last_opened_at),
            )
        )
        self._c.execute(
            insert(t.project_settings).values(
                project_id=project.id, **_settings_row(project.settings)
            )
        )

    def update_settings(self, project_id: str, settings: ProjectSettings) -> None:
        self._c.execute(
            update(t.project_settings)
            .where(t.project_settings.c.project_id == project_id)
            .values(**_settings_row(settings))
        )

    def set_trusted(self, project_id: str, trusted: bool) -> None:
        self._c.execute(
            update(t.project).where(t.project.c.id == project_id).values(trusted=int(trusted))
        )

    def delete(self, project_id: str) -> bool:
        res = self._c.execute(delete(t.project).where(t.project.c.id == project_id))
        return res.rowcount == 1

    def set_lifecycle(
        self, project_id: str, *, archived_at: datetime | None, trashed_at: datetime | None
    ) -> None:
        if archived_at is None and trashed_at is None:
            self._c.execute(
                delete(t.project_lifecycle).where(t.project_lifecycle.c.project_id == project_id)
            )
            return
        values = {
            "archived_at": to_db(archived_at) if archived_at else None,
            "trashed_at": to_db(trashed_at) if trashed_at else None,
        }
        stmt = sqlite_insert(t.project_lifecycle).values(project_id=project_id, **values)
        self._c.execute(stmt.on_conflict_do_update(index_elements=["project_id"], set_=values))


class SqlSpaceRepository:
    def __init__(self, conn: Connection) -> None:
        self._c = conn

    def _query(self):  # type: ignore[no-untyped-def]
        wp, lc = t.space_project.c, t.project_lifecycle.c
        count = (
            select(func.count())
            .select_from(
                t.space_project.join(
                    t.project_lifecycle, lc.project_id == wp.project_id, isouter=True
                )
            )
            .where(
                wp.space_id == t.space.c.id,
                lc.trashed_at.is_(None),
                lc.archived_at.is_(None),
            )
            .scalar_subquery()
            .label("project_count")
        )
        return select(t.space, count)

    @staticmethod
    def _to_entity(row: Any) -> Space:
        m = row._mapping
        return Space(
            id=m["id"],
            name=m["name"],
            created_at=from_db(m["created_at"]),
            updated_at=from_db(m["updated_at"]),
            project_count=int(m["project_count"] or 0),
        )

    def list(self) -> Sequence[Space]:
        q = self._query().order_by(func.lower(t.space.c.name), t.space.c.id)
        return [self._to_entity(r) for r in self._c.execute(q)]

    def get(self, space_id: str) -> Space | None:
        row = self._c.execute(self._query().where(t.space.c.id == space_id)).first()
        return None if row is None else self._to_entity(row)

    def find_by_name(self, name: str) -> Space | None:
        q = self._query().where(func.lower(t.space.c.name) == name.lower())
        row = self._c.execute(q).first()
        return None if row is None else self._to_entity(row)

    def add(self, space: Space) -> None:
        self._c.execute(
            insert(t.space).values(
                id=space.id,
                name=space.name,
                created_at=to_db(space.created_at),
                updated_at=to_db(space.updated_at),
            )
        )

    def rename(self, space_id: str, name: str, at: datetime) -> None:
        self._c.execute(
            update(t.space).where(t.space.c.id == space_id).values(name=name, updated_at=to_db(at))
        )

    def delete(self, space_id: str) -> bool:
        res = self._c.execute(delete(t.space).where(t.space.c.id == space_id))
        return res.rowcount == 1

    def move_project(self, project_id: str, space_id: str | None, at: datetime) -> bool:
        wp = t.space_project.c
        current = self._c.execute(
            select(wp.space_id).where(wp.project_id == project_id)
        ).scalar_one_or_none()
        if current == space_id:
            return False
        if current is not None:
            self._c.execute(delete(t.space_project).where(wp.project_id == project_id))
        if space_id is not None:
            self._c.execute(
                insert(t.space_project).values(
                    space_id=space_id, project_id=project_id, added_at=to_db(at)
                )
            )
        return True

    def remove_project(self, space_id: str, project_id: str) -> bool:
        wp = t.space_project.c
        res = self._c.execute(
            delete(t.space_project).where(wp.space_id == space_id, wp.project_id == project_id)
        )
        return res.rowcount == 1


def _settings_row(s: ProjectSettings) -> dict[str, Any]:
    return {
        "root_tex": s.root_tex,
        "engine": s.engine.value,
        "auto_build": int(s.auto_build),
        "auto_save": int(s.auto_save),
        "debounce_ms": s.debounce_ms,
        "timeout_seconds": s.timeout_seconds,
    }


class SqlAuditRepository:
    def __init__(self, conn: Connection) -> None:
        self._c = conn

    def add(
        self,
        *,
        client_kind: str | None,
        client_label: str | None,
        project_id: str | None,
        action: str,
        outcome: str,
        request_id: str,
        metadata: Mapping[str, Any],
        at: datetime,
    ) -> None:
        self._c.execute(
            insert(t.audit_event).values(
                client_kind=client_kind,
                client_label=client_label,
                project_id=project_id,
                action=action,
                outcome=outcome,
                request_id=request_id,
                metadata_json=json.dumps(dict(metadata), sort_keys=True, default=str),
                created_at=to_db(at),
            )
        )


class SqlUnitOfWork:
    """One connection + one transaction per use case. Rolls back unless committed."""

    projects: ProjectRepository
    spaces: SpaceRepository
    audit: AuditRepository
    builds: SqlBuildRepository
    leases: SqlLeaseRepository
    drafts: SqlDraftRepository
    sessions: SqlSessionRepository
    proposals: SqlProposalRepository
    activity: SqlActivityRepository
    library: SqlLibraryRepository
    organisation: SqlOrganisationRepository
    reference_proposals: SqlReferenceProposalRepository
    research_sessions: SqlResearchSessionRepository
    annotations: SqlAnnotationRepository
    findings: SqlFindingRepository

    def __init__(self, engine: Engine, *, write: bool) -> None:
        self._engine = engine
        self._write = write
        self._conn: Connection | None = None
        self._committed = False

    def __enter__(self) -> Self:
        conn = self._engine.connect()
        if self._write:
            conn.execution_options(sqlite_begin="IMMEDIATE")
        conn.begin()
        self._conn = conn
        self.projects = SqlProjectRepository(conn)
        self.spaces = SqlSpaceRepository(conn)
        self.audit = SqlAuditRepository(conn)
        self.builds = SqlBuildRepository(conn)
        self.leases = SqlLeaseRepository(conn)
        self.drafts = SqlDraftRepository(conn)
        self.sessions = SqlSessionRepository(conn)
        self.proposals = SqlProposalRepository(conn)
        self.activity = SqlActivityRepository(conn)
        self.library = SqlLibraryRepository(conn)
        self.organisation = SqlOrganisationRepository(conn)
        self.reference_proposals = SqlReferenceProposalRepository(conn)
        self.research_sessions = SqlResearchSessionRepository(conn)
        self.annotations = SqlAnnotationRepository(conn)
        self.findings = SqlFindingRepository(conn)
        return self

    def commit(self) -> None:
        assert self._conn is not None
        self._conn.commit()
        self._committed = True

    def __exit__(self, *exc: object) -> None:
        assert self._conn is not None
        try:
            if not self._committed:
                self._conn.rollback()
        finally:
            self._conn.close()
            self._conn = None


class SqlUnitOfWorkFactory:
    def __init__(self, engine: Engine) -> None:
        self._engine = engine

    def __call__(self, *, write: bool = False) -> UnitOfWork:
        return SqlUnitOfWork(self._engine, write=write)
