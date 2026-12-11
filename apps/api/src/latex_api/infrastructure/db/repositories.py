"""SQLAlchemy Core repositories and unit of work."""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any, Self

from sqlalchemy import Connection, Engine, and_, delete, insert, or_, select, update

from latex_api.domain.auth import Principal, PrincipalKind, Scope
from latex_api.domain.ports import (
    AuditRepository,
    LoginCodeRepository,
    PrincipalRepository,
    ProjectRepository,
    UnitOfWork,
)
from latex_api.domain.projects import Engine as TexEngine
from latex_api.domain.projects import Project, ProjectSettings

from . import tables as t
from .build_repository import SqlBuildRepository
from .editor_repositories import SqlDraftRepository, SqlLeaseRepository, SqlSessionRepository
from .patch_repository import SqlActivityRepository, SqlProposalRepository
from .timefmt import from_db, opt_from_db, to_db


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

    def list(
        self, *, limit: int, after: tuple[datetime, str] | None, only_id: str | None
    ) -> Sequence[Project]:
        q = self._query()
        if only_id is not None:
            q = q.where(t.project.c.id == only_id)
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


class SqlPrincipalRepository:
    def __init__(self, conn: Connection) -> None:
        self._c = conn

    @staticmethod
    def _to_entity(row: Any) -> Principal:
        m = row._mapping
        scopes = frozenset(Scope(s) for s in json.loads(m["scopes_json"]) if s in Scope)
        return Principal(
            id=m["id"],
            kind=PrincipalKind(m["kind"]),
            label=m["label"],
            project_id=m["project_id"],
            scopes=scopes,
            created_at=from_db(m["created_at"]),
            expires_at=from_db(m["expires_at"]),
            revoked_at=opt_from_db(m["revoked_at"]),
        )

    def _select(self):  # type: ignore[no-untyped-def]
        cols = [c for c in t.principal.c if c.name != "token_hash"]
        return select(*cols)

    def get(self, principal_id: str) -> Principal | None:
        row = self._c.execute(self._select().where(t.principal.c.id == principal_id)).first()
        return None if row is None else self._to_entity(row)

    def get_by_token_hash(self, token_hash: str) -> Principal | None:
        row = self._c.execute(self._select().where(t.principal.c.token_hash == token_hash)).first()
        return None if row is None else self._to_entity(row)

    def add(self, principal: Principal, token_hash: str) -> None:
        self._c.execute(
            insert(t.principal).values(
                id=principal.id,
                kind=principal.kind.value,
                label=principal.label,
                project_id=principal.project_id,
                token_hash=token_hash,
                scopes_json=json.dumps(sorted(s.value for s in principal.scopes)),
                created_at=to_db(principal.created_at),
                expires_at=to_db(principal.expires_at),
                revoked_at=None,
            )
        )

    def list(self, *, include_revoked: bool, limit: int) -> Sequence[Principal]:
        q = self._select()
        if not include_revoked:
            q = q.where(t.principal.c.revoked_at.is_(None))
        q = q.order_by(t.principal.c.created_at.desc(), t.principal.c.id).limit(limit)
        return [self._to_entity(r) for r in self._c.execute(q)]

    def revoke(self, principal_id: str, at: datetime) -> bool:
        res = self._c.execute(
            update(t.principal)
            .where(t.principal.c.id == principal_id, t.principal.c.revoked_at.is_(None))
            .values(revoked_at=to_db(at))
        )
        return res.rowcount == 1


class SqlLoginCodeRepository:
    def __init__(self, conn: Connection) -> None:
        self._c = conn

    def add(self, code_hash: str, expires_at: datetime) -> None:
        self._c.execute(
            insert(t.browser_login_code).values(code_hash=code_hash, expires_at=to_db(expires_at))
        )

    def consume(self, code_hash: str, now: datetime) -> bool:
        """Atomic single use: succeeds only for an unconsumed, unexpired code."""
        res = self._c.execute(
            update(t.browser_login_code)
            .where(
                t.browser_login_code.c.code_hash == code_hash,
                t.browser_login_code.c.consumed_at.is_(None),
                t.browser_login_code.c.expires_at > to_db(now),
            )
            .values(consumed_at=to_db(now))
        )
        return res.rowcount == 1

    def purge_expired(self, now: datetime) -> int:
        res = self._c.execute(
            delete(t.browser_login_code).where(t.browser_login_code.c.expires_at <= to_db(now))
        )
        return res.rowcount


class SqlAuditRepository:
    def __init__(self, conn: Connection) -> None:
        self._c = conn

    def add(
        self,
        *,
        principal_id: str | None,
        project_id: str | None,
        action: str,
        outcome: str,
        request_id: str,
        metadata: Mapping[str, Any],
        at: datetime,
    ) -> None:
        self._c.execute(
            insert(t.audit_event).values(
                principal_id=principal_id,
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
    principals: PrincipalRepository
    login_codes: LoginCodeRepository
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
        self.principals = SqlPrincipalRepository(conn)
        self.login_codes = SqlLoginCodeRepository(conn)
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
