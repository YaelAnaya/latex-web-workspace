"""SQLAlchemy Core repositories for the editor lease, drafts and UI session (M2-05)."""

from __future__ import annotations

import json
from collections.abc import Sequence
from datetime import datetime
from typing import Any

from sqlalchemy import Connection, LargeBinary, cast, delete, func, insert, select, update

from latex_api.domain.editor import Draft, DraftInfo, EditorLease, SessionState, SessionTab
from latex_api.domain.files import Eol

from . import tables as t
from .timefmt import from_db, to_db


class SqlLeaseRepository:
    def __init__(self, conn: Connection) -> None:
        self._c = conn

    def get(self, project_id: str) -> EditorLease | None:
        row = self._c.execute(
            select(t.editor_lease).where(t.editor_lease.c.project_id == project_id)
        ).first()
        if row is None:
            return None
        m = row._mapping
        return EditorLease(
            project_id=m["project_id"],
            generation=m["generation"],
            principal_id=m["principal_id"],
            expires_at=from_db(m["expires_at"]),
            dirty_paths=tuple(json.loads(m["dirty_paths_json"])),
        )

    def put(self, lease: EditorLease) -> None:
        values = {
            "generation": lease.generation,
            "principal_id": lease.principal_id,
            "expires_at": to_db(lease.expires_at),
            "dirty_paths_json": json.dumps(list(lease.dirty_paths), ensure_ascii=False),
        }
        res = self._c.execute(
            update(t.editor_lease)
            .where(t.editor_lease.c.project_id == lease.project_id)
            .values(**values)
        )
        if res.rowcount == 0:
            self._c.execute(insert(t.editor_lease).values(project_id=lease.project_id, **values))

    def delete(self, project_id: str) -> bool:
        res = self._c.execute(
            delete(t.editor_lease).where(t.editor_lease.c.project_id == project_id)
        )
        return res.rowcount == 1

    def active_project_ids(self, now: datetime) -> Sequence[str]:
        rows = self._c.execute(
            select(t.editor_lease.c.project_id).where(t.editor_lease.c.expires_at > to_db(now))
        )
        return [r.project_id for r in rows]


# LENGTH() of a BLOB counts bytes (UTF-8), LENGTH() of TEXT counts characters.
_DRAFT_BYTES = func.length(cast(t.draft.c.content, LargeBinary))


class SqlDraftRepository:
    def __init__(self, conn: Connection) -> None:
        self._c = conn

    @staticmethod
    def _key(project_id: str, path: str) -> Any:
        return (t.draft.c.project_id == project_id) & (t.draft.c.relative_path == path)

    def get(self, project_id: str, path: str) -> Draft | None:
        row = self._c.execute(select(t.draft).where(self._key(project_id, path))).first()
        if row is None:
            return None
        m = row._mapping
        return Draft(
            project_id=m["project_id"],
            path=m["relative_path"],
            base_hash=m["base_hash"],
            content=m["content"],
            eol=Eol(m["eol"]),
            bom=bool(m["bom"]),
            generation=m["editor_generation"],
            buffer_version=m["buffer_version"],
            updated_at=from_db(m["updated_at"]),
        )

    def list(self, project_id: str) -> Sequence[DraftInfo]:
        rows = self._c.execute(
            select(
                t.draft.c.relative_path,
                t.draft.c.base_hash,
                t.draft.c.eol,
                t.draft.c.bom,
                t.draft.c.editor_generation,
                t.draft.c.buffer_version,
                t.draft.c.updated_at,
                _DRAFT_BYTES.label("size_bytes"),
            )
            .where(t.draft.c.project_id == project_id)
            .order_by(t.draft.c.relative_path)
        )
        return [
            DraftInfo(
                path=r.relative_path,
                base_hash=r.base_hash,
                eol=Eol(r.eol),
                bom=bool(r.bom),
                generation=r.editor_generation,
                buffer_version=r.buffer_version,
                updated_at=from_db(r.updated_at),
                size_bytes=int(r.size_bytes or 0),
            )
            for r in rows
        ]

    def paths(self, project_id: str) -> Sequence[str]:
        rows = self._c.execute(
            select(t.draft.c.relative_path).where(t.draft.c.project_id == project_id)
        )
        return [r.relative_path for r in rows]

    def put(self, draft: Draft) -> None:
        values = {
            "base_hash": draft.base_hash,
            "content": draft.content,
            "eol": draft.eol.value,
            "bom": int(draft.bom),
            "editor_generation": draft.generation,
            "buffer_version": draft.buffer_version,
            "updated_at": to_db(draft.updated_at),
        }
        res = self._c.execute(
            update(t.draft).where(self._key(draft.project_id, draft.path)).values(**values)
        )
        if res.rowcount == 0:
            self._c.execute(
                insert(t.draft).values(
                    project_id=draft.project_id, relative_path=draft.path, **values
                )
            )

    def delete(self, project_id: str, path: str) -> bool:
        res = self._c.execute(delete(t.draft).where(self._key(project_id, path)))
        return res.rowcount == 1

    def usage(self, project_id: str, *, excluding_path: str) -> tuple[int, int]:
        row = self._c.execute(
            select(func.count(), func.coalesce(func.sum(_DRAFT_BYTES), 0)).where(
                t.draft.c.project_id == project_id, t.draft.c.relative_path != excluding_path
            )
        ).one()
        return int(row[0]), int(row[1])


class SqlSessionRepository:
    def __init__(self, conn: Connection) -> None:
        self._c = conn

    def get(self, project_id: str) -> SessionState | None:
        row = self._c.execute(select(t.session).where(t.session.c.project_id == project_id)).first()
        if row is None:
            return None
        tabs = self._c.execute(
            select(t.session_tab)
            .where(t.session_tab.c.project_id == project_id)
            .order_by(t.session_tab.c.tab_order)
        )
        m = row._mapping
        return SessionState(
            active_path=m["active_path"],
            tabs=tuple(
                SessionTab(
                    path=r.relative_path,
                    cursor_line=r.cursor_line,
                    cursor_character=r.cursor_character,
                    scroll_top=float(r.scroll_top),
                )
                for r in tabs
            ),
            layout=json.loads(m["layout_json"]),
            viewer=json.loads(m["viewer_json"]),
            updated_at=from_db(m["updated_at"]),
        )

    def put(self, project_id: str, state: SessionState) -> None:
        assert state.updated_at is not None
        values = {
            "active_path": state.active_path,
            "layout_json": json.dumps(dict(state.layout), ensure_ascii=False),
            "viewer_json": json.dumps(dict(state.viewer), ensure_ascii=False),
            "updated_at": to_db(state.updated_at),
        }
        res = self._c.execute(
            update(t.session).where(t.session.c.project_id == project_id).values(**values)
        )
        if res.rowcount == 0:
            self._c.execute(insert(t.session).values(project_id=project_id, **values))
        self._c.execute(delete(t.session_tab).where(t.session_tab.c.project_id == project_id))
        if state.tabs:
            self._c.execute(
                insert(t.session_tab),
                [
                    {
                        "project_id": project_id,
                        "relative_path": tab.path,
                        "tab_order": index,
                        "cursor_line": tab.cursor_line,
                        "cursor_character": tab.cursor_character,
                        "scroll_top": tab.scroll_top,
                    }
                    for index, tab in enumerate(state.tabs)
                ],
            )
