"""SQLAlchemy Core repository for ``build``, ``artifact`` and ``last_good_artifact``."""

from __future__ import annotations

import json
from collections.abc import Sequence
from datetime import datetime
from typing import Any

from sqlalchemy import Connection, and_, delete, insert, or_, select, text, update
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from latex_api.domain.builds import (
    ACTIVE,
    TERMINAL,
    ArtifactRecord,
    Build,
    BuildStatus,
    BuildTrigger,
    sources_for,
)
from latex_api.domain.projects import Engine

from . import tables as t
from .timefmt import from_db, opt_from_db, to_db

_TIME_FIELDS = {"started_at", "finished_at"}
_ALLOWED_FIELDS = {
    "started_at",
    "finished_at",
    "exit_code",
    "error_code",
    "manifest_key",
    "log_key",
    "log_truncated",
}


class SqlBuildRepository:
    def __init__(self, conn: Connection) -> None:
        self._c = conn

    # -- builds ------------------------------------------------------------------

    def _select(self):  # type: ignore[no-untyped-def]
        return select(t.build, t.artifact.c.id.label("artifact_id")).join(
            t.artifact, t.artifact.c.build_id == t.build.c.id, isouter=True
        )

    @staticmethod
    def _to_entity(row: Any) -> Build:
        m = row._mapping
        return Build(
            id=m["id"],
            project_id=m["project_id"],
            root_tex=m["root_tex"],
            engine=Engine(m["engine"]),
            trigger=BuildTrigger(m["trigger"]),
            status=BuildStatus(m["status"]),
            created_at=from_db(m["created_at"]),
            started_at=opt_from_db(m["started_at"]),
            finished_at=opt_from_db(m["finished_at"]),
            idempotency_key=m["idempotency_key"],
            principal_id=m["principal_id"],
            exit_code=m["exit_code"],
            error_code=m["error_code"],
            manifest_key=m["manifest_key"],
            log_key=m["log_key"],
            log_truncated=bool(m["log_truncated"]),
            artifact_id=m["artifact_id"],
        )

    def get(self, project_id: str, build_id: str) -> Build | None:
        row = self._c.execute(
            self._select().where(t.build.c.id == build_id, t.build.c.project_id == project_id)
        ).first()
        return None if row is None else self._to_entity(row)

    def get_any(self, build_id: str) -> Build | None:
        row = self._c.execute(self._select().where(t.build.c.id == build_id)).first()
        return None if row is None else self._to_entity(row)

    def find_idempotent(self, project_id: str, principal_id: str, key: str) -> Build | None:
        row = self._c.execute(
            self._select().where(
                t.build.c.project_id == project_id,
                t.build.c.principal_id == principal_id,
                t.build.c.idempotency_key == key,
            )
        ).first()
        return None if row is None else self._to_entity(row)

    def queued_for_project(self, project_id: str) -> Build | None:
        row = self._c.execute(
            self._select()
            .where(t.build.c.project_id == project_id, t.build.c.status == BuildStatus.QUEUED)
            .order_by(t.build.c.created_at, t.build.c.id)
        ).first()
        return None if row is None else self._to_entity(row)

    def add(self, build: Build) -> None:
        self._c.execute(
            insert(t.build).values(
                id=build.id,
                project_id=build.project_id,
                root_tex=build.root_tex,
                engine=build.engine.value,
                trigger=build.trigger.value,
                status=build.status.value,
                created_at=to_db(build.created_at),
                started_at=None,
                idempotency_key=build.idempotency_key,
                principal_id=build.principal_id,
                finished_at=None,
                exit_code=None,
                error_code=None,
                manifest_key=None,
                log_key=None,
                log_truncated=0,
            )
        )

    def upgrade_queued(
        self,
        build_id: str,
        *,
        trigger: BuildTrigger,
        principal_id: str | None,
        idempotency_key: str | None,
        root_tex: str,
        engine: Engine,
    ) -> bool:
        res = self._c.execute(
            update(t.build)
            .where(t.build.c.id == build_id, t.build.c.status == BuildStatus.QUEUED)
            .values(
                trigger=trigger.value,
                principal_id=principal_id,
                idempotency_key=idempotency_key,
                root_tex=root_tex,
                engine=engine.value,
            )
        )
        return res.rowcount == 1

    def transition(
        self,
        build_id: str,
        dst: BuildStatus,
        *,
        expected: frozenset[BuildStatus] | None = None,
        **fields: Any,
    ) -> bool:
        """Compare-and-set: move to ``dst`` only from an allowed (or ``expected``) state."""
        unknown = set(fields) - _ALLOWED_FIELDS
        if unknown:
            raise ValueError(f"unknown build fields {sorted(unknown)}")
        sources = expected if expected is not None else sources_for(dst)
        values: dict[str, Any] = {"status": dst.value}
        for name, value in fields.items():
            if name in _TIME_FIELDS and value is not None:
                value = to_db(value)
            if name == "log_truncated":
                value = int(bool(value))
            values[name] = value
        res = self._c.execute(
            update(t.build)
            .where(t.build.c.id == build_id, t.build.c.status.in_([s.value for s in sources]))
            .values(**values)
        )
        return res.rowcount == 1

    def list(
        self, project_id: str, *, limit: int, before: tuple[datetime, str] | None
    ) -> Sequence[Build]:
        q = self._select().where(t.build.c.project_id == project_id)
        if before is not None:
            created, bid = to_db(before[0]), before[1]
            q = q.where(
                or_(
                    t.build.c.created_at < created,
                    and_(t.build.c.created_at == created, t.build.c.id < bid),
                )
            )
        q = q.order_by(t.build.c.created_at.desc(), t.build.c.id.desc()).limit(limit)
        return [self._to_entity(r) for r in self._c.execute(q)]

    def latest_terminal(self, project_id: str) -> Build | None:
        row = self._c.execute(
            self._select()
            .where(
                t.build.c.project_id == project_id,
                t.build.c.status.in_([s.value for s in TERMINAL]),
            )
            .order_by(t.build.c.created_at.desc(), t.build.c.id.desc())
        ).first()
        return None if row is None else self._to_entity(row)

    def active(self) -> Sequence[Build]:
        rows = self._c.execute(
            self._select()
            .where(t.build.c.status.in_([s.value for s in ACTIVE]))
            .order_by(t.build.c.created_at, t.build.c.id)
        )
        return [self._to_entity(r) for r in rows]

    def oldest_queued(self) -> Build | None:
        row = self._c.execute(
            self._select()
            .where(t.build.c.status == BuildStatus.QUEUED)
            .order_by(t.build.c.created_at, t.build.c.id)
        ).first()
        return None if row is None else self._to_entity(row)

    def terminal_ids_by_age(self, project_id: str) -> Sequence[str]:
        """Terminal build ids of a project, newest first."""
        rows = self._c.execute(
            select(t.build.c.id)
            .where(
                t.build.c.project_id == project_id,
                t.build.c.status.in_([s.value for s in TERMINAL]),
            )
            .order_by(t.build.c.created_at.desc(), t.build.c.id.desc())
        )
        return [r.id for r in rows]

    def delete(self, build_id: str) -> None:
        self._c.execute(delete(t.build).where(t.build.c.id == build_id))

    def all_ids(self) -> set[str]:
        return {r.id for r in self._c.execute(select(t.build.c.id))}

    def project_ids_with_builds(self) -> set[str]:
        return {r.project_id for r in self._c.execute(select(t.build.c.project_id).distinct())}

    # -- artifacts ---------------------------------------------------------------

    @staticmethod
    def _artifact(row: Any) -> ArtifactRecord:
        m = row._mapping
        return ArtifactRecord(
            id=m["id"],
            project_id=m["project_id"],
            build_id=m["build_id"],
            pdf_key=m["pdf_key"],
            synctex_key=m["synctex_key"],
            pdf_sha256=m["pdf_sha256"],
            byte_length=m["byte_length"],
            server_validated=bool(m["server_validated"]),
            created_at=from_db(m["created_at"]),
        )

    def add_artifact(self, artifact: ArtifactRecord) -> None:
        self._c.execute(
            insert(t.artifact).values(
                id=artifact.id,
                project_id=artifact.project_id,
                build_id=artifact.build_id,
                pdf_key=artifact.pdf_key,
                synctex_key=artifact.synctex_key,
                pdf_sha256=artifact.pdf_sha256,
                byte_length=artifact.byte_length,
                server_validated=int(artifact.server_validated),
                created_at=to_db(artifact.created_at),
            )
        )

    def get_artifact(self, project_id: str, artifact_id: str) -> ArtifactRecord | None:
        row = self._c.execute(
            select(t.artifact).where(
                t.artifact.c.id == artifact_id, t.artifact.c.project_id == project_id
            )
        ).first()
        return None if row is None else self._artifact(row)

    def artifact_for_build(self, build_id: str) -> ArtifactRecord | None:
        row = self._c.execute(select(t.artifact).where(t.artifact.c.build_id == build_id)).first()
        return None if row is None else self._artifact(row)

    def set_last_good(self, project_id: str, artifact_id: str) -> None:
        stmt = sqlite_insert(t.last_good_artifact).values(
            project_id=project_id, artifact_id=artifact_id
        )
        self._c.execute(
            stmt.on_conflict_do_update(
                index_elements=[t.last_good_artifact.c.project_id],
                set_={"artifact_id": artifact_id},
            )
        )

    def last_good(self, project_id: str) -> ArtifactRecord | None:
        row = self._c.execute(
            select(t.artifact)
            .join(t.last_good_artifact, t.last_good_artifact.c.artifact_id == t.artifact.c.id)
            .where(t.last_good_artifact.c.project_id == project_id)
        ).first()
        return None if row is None else self._artifact(row)

    def artifacts(self, project_id: str | None = None) -> Sequence[ArtifactRecord]:
        q = select(t.artifact)
        if project_id is not None:
            q = q.where(t.artifact.c.project_id == project_id)
        q = q.order_by(t.artifact.c.created_at, t.artifact.c.id)
        return [self._artifact(r) for r in self._c.execute(q)]

    def delete_artifact(self, artifact_id: str) -> None:
        self._c.execute(delete(t.artifact).where(t.artifact.c.id == artifact_id))

    # -- editor lease (read-only; the documents feature owns writes) ---------------

    def lease_dirty_paths(self, project_id: str, now: datetime) -> tuple[str, ...]:
        row = self._c.execute(
            text(
                "SELECT dirty_paths_json FROM editor_lease "
                "WHERE project_id = :project_id AND expires_at > :now"
            ),
            {"project_id": project_id, "now": to_db(now)},
        ).first()
        if row is None:
            return ()
        try:
            value = json.loads(row[0])
        except (TypeError, ValueError):
            return ()
        if not isinstance(value, list):
            return ()
        return tuple(sorted({p for p in value if isinstance(p, str) and p}))
