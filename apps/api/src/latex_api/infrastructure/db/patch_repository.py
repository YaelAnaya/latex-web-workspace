"""SQLAlchemy Core repositories for ``patch_proposal`` and the project activity (audit) feed."""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any

from sqlalchemy import Connection, and_, insert, or_, select, update

from latex_api.domain.proposals import (
    EXPIRABLE,
    PURGED_ON,
    ActivityRecord,
    PatchProposal,
    ProposalStatus,
)

from . import tables as t
from .timefmt import from_db, opt_from_db, to_db

_TIME_FIELDS = {"approved_at", "applied_at", "expires_at"}
_ALLOWED_FIELDS = {
    "approved_by_kind",
    "approved_by_label",
    "approved_at",
    "applied_at",
    "expires_at",
    "result_hash",
}


class SqlProposalRepository:
    def __init__(self, conn: Connection) -> None:
        self._c = conn

    @staticmethod
    def _to_entity(row: Any) -> PatchProposal:
        m = row._mapping
        return PatchProposal(
            id=m["id"],
            project_id=m["project_id"],
            proposer_client_id=m["client_id"],
            path=m["relative_path"],
            base_hash=m["base_hash"],
            patch_text=m["patch_text"],
            patch_digest=m["patch_digest"],
            idempotency_key=m["idempotency_key"],
            status=ProposalStatus(m["status"]),
            created_at=from_db(m["created_at"]),
            expires_at=from_db(m["expires_at"]),
            proposer_kind=m["client_kind"],
            proposer_label=m["client_label"],
            approved_by_kind=m["approved_by_kind"],
            approved_by_label=m["approved_by_label"],
            approved_at=opt_from_db(m["approved_at"]),
            applied_at=opt_from_db(m["applied_at"]),
            result_hash=m["result_hash"],
        )

    def get(self, project_id: str, proposal_id: str) -> PatchProposal | None:
        p = t.patch_proposal
        row = self._c.execute(
            select(p).where(p.c.id == proposal_id, p.c.project_id == project_id)
        ).first()
        return None if row is None else self._to_entity(row)

    def find_idempotent(self, project_id: str, client_id: str, key: str) -> PatchProposal | None:
        p = t.patch_proposal
        row = self._c.execute(
            select(p).where(
                p.c.project_id == project_id,
                p.c.client_id == client_id,
                p.c.idempotency_key == key,
            )
        ).first()
        return None if row is None else self._to_entity(row)

    def add(self, proposal: PatchProposal) -> None:
        self._c.execute(
            insert(t.patch_proposal).values(
                id=proposal.id,
                project_id=proposal.project_id,
                client_id=proposal.proposer_client_id,
                client_kind=proposal.proposer_kind,
                client_label=proposal.proposer_label,
                relative_path=proposal.path,
                base_hash=proposal.base_hash,
                patch_text=proposal.patch_text,
                patch_digest=proposal.patch_digest,
                idempotency_key=proposal.idempotency_key,
                status=proposal.status.value,
                created_at=to_db(proposal.created_at),
                expires_at=to_db(proposal.expires_at),
                approved_by_kind=proposal.approved_by_kind,
                approved_by_label=proposal.approved_by_label,
                approved_at=None if proposal.approved_at is None else to_db(proposal.approved_at),
                applied_at=None if proposal.applied_at is None else to_db(proposal.applied_at),
                result_hash=proposal.result_hash,
            )
        )

    def list(
        self,
        project_id: str,
        *,
        client_id: str | None,
        statuses: Sequence[ProposalStatus] | None,
        limit: int,
        after: tuple[datetime, str] | None,
    ) -> Sequence[PatchProposal]:
        p = t.patch_proposal
        q = select(p).where(p.c.project_id == project_id)
        if client_id is not None:
            q = q.where(p.c.client_id == client_id)
        if statuses:
            q = q.where(p.c.status.in_([s.value for s in statuses]))
        if after is not None:
            created, pid = to_db(after[0]), after[1]
            q = q.where(
                or_(p.c.created_at < created, and_(p.c.created_at == created, p.c.id < pid))
            )
        q = q.order_by(p.c.created_at.desc(), p.c.id.desc()).limit(limit)
        return [self._to_entity(r) for r in self._c.execute(q)]

    def transition(
        self,
        proposal_id: str,
        *,
        source: ProposalStatus,
        target: ProposalStatus,
        fields: Mapping[str, Any] | None = None,
    ) -> bool:
        values: dict[str, Any] = {"status": target.value}
        for key, value in (fields or {}).items():
            if key not in _ALLOWED_FIELDS:
                raise ValueError(f"field not updatable: {key}")
            values[key] = to_db(value) if key in _TIME_FIELDS and value is not None else value
        if target in PURGED_ON:
            values["patch_text"] = ""
        p = t.patch_proposal
        res = self._c.execute(
            update(p).where(p.c.id == proposal_id, p.c.status == source.value).values(**values)
        )
        return res.rowcount == 1

    def overdue(self, project_id: str | None, now: datetime) -> Sequence[PatchProposal]:
        p = t.patch_proposal
        q = select(p).where(
            p.c.status.in_([s.value for s in EXPIRABLE]), p.c.expires_at <= to_db(now)
        )
        if project_id is not None:
            q = q.where(p.c.project_id == project_id)
        return [self._to_entity(r) for r in self._c.execute(q.order_by(p.c.created_at))]

    def with_status(self, status: ProposalStatus) -> Sequence[PatchProposal]:
        p = t.patch_proposal
        q = select(p).where(p.c.status == status.value).order_by(p.c.created_at)
        return [self._to_entity(r) for r in self._c.execute(q)]


class SqlActivityRepository:
    def __init__(self, conn: Connection) -> None:
        self._c = conn

    def list(
        self, project_id: str, *, limit: int, before_id: int | None
    ) -> Sequence[ActivityRecord]:
        a = t.audit_event
        q = select(a).where(a.c.project_id == project_id)
        if before_id is not None:
            q = q.where(a.c.id < before_id)
        q = q.order_by(a.c.id.desc()).limit(limit)
        out: list[ActivityRecord] = []
        for row in self._c.execute(q):
            m = row._mapping
            try:
                metadata = json.loads(m["metadata_json"])
            except ValueError:
                metadata = {}
            out.append(
                ActivityRecord(
                    id=m["id"],
                    action=m["action"],
                    outcome=m["outcome"],
                    client_kind=m["client_kind"],
                    client_label=m["client_label"],
                    request_id=m["request_id"],
                    metadata=metadata if isinstance(metadata, dict) else {},
                    created_at=from_db(m["created_at"]),
                )
            )
        return out
