"""SQLAlchemy Core repositories and unit of work."""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any, Self

from sqlalchemy import Connection, Engine, and_, delete, insert, or_, select, update

from latex_api.domain.ports import (
    AuditRepository,
    ProjectRepository,
    UnitOfWork,
)
from latex_api.domain.projects import Engine as TexEngine
from latex_api.domain.projects import Project, ProjectSettings

from . import tables as t
from .build_repository import SqlBuildRepository
from .editor_repositories import SqlDraftRepository, SqlLeaseRepository, SqlSessionRepository
from .patch_repository import SqlActivityRepository, SqlProposalRepository
from .timefmt import from_db, to_db


class SqlProjectRepository:
    def __init__(self, conn: Connection) -> None:
        self._c = conn

    def _query(self):  # type: ignore[no-untyped-def]
        return select(t.project, t.project_settings).join(
            t.project_settings, t.project_settings.c.project_id == t.project.c.id, isouter=True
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
        )

    def get(self, project_id: str) -> Project | None:
        row = self._c.execute(self._query().where(t.project.c.id == project_id)).first()
        return None if row is None else self._to_entity(row)

    def list(self, *, limit: int, after: tuple[datetime, str] | None) -> Sequence[Project]:
        q = self._query()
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
    audit: AuditRepository
    builds: SqlBuildRepository
    leases: SqlLeaseRepository
    drafts: SqlDraftRepository
    sessions: SqlSessionRepository
    proposals: SqlProposalRepository
    activity: SqlActivityRepository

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
        self.audit = SqlAuditRepository(conn)
        self.builds = SqlBuildRepository(conn)
        self.leases = SqlLeaseRepository(conn)
        self.drafts = SqlDraftRepository(conn)
        self.sessions = SqlSessionRepository(conn)
        self.proposals = SqlProposalRepository(conn)
        self.activity = SqlActivityRepository(conn)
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
