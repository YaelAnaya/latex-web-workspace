"""App setting ``git.identity`` ({name, email}) in the ``app_setting`` table (no migration)."""

from __future__ import annotations

import json
from datetime import datetime

from sqlalchemy import Engine, delete, select
from sqlalchemy.dialects.sqlite import insert

from latex_api.domain.git import GitIdentityValue

from .tables import app_setting
from .timefmt import to_db

GIT_IDENTITY_KEY = "git.identity"


class SqlGitIdentityStore:
    def __init__(self, engine: Engine) -> None:
        self._engine = engine

    def get(self) -> GitIdentityValue | None:
        with self._engine.connect() as conn, conn.begin():
            row = conn.execute(
                select(app_setting.c.value_json).where(app_setting.c.key == GIT_IDENTITY_KEY)
            ).first()
        if row is None:
            return None
        try:
            value = json.loads(row.value_json)
            name, email = value["name"], value["email"]
        except (ValueError, KeyError, TypeError):
            return None
        if not isinstance(name, str) or not isinstance(email, str) or not name or not email:
            return None
        return GitIdentityValue(name, email)

    def set(self, identity: GitIdentityValue | None, now: datetime) -> None:
        conn = self._engine.connect()
        try:
            conn.execution_options(sqlite_begin="IMMEDIATE")
            with conn.begin():
                if identity is None:
                    conn.execute(delete(app_setting).where(app_setting.c.key == GIT_IDENTITY_KEY))
                    return
                value = json.dumps({"name": identity.name, "email": identity.email})
                stmt = insert(app_setting).values(
                    key=GIT_IDENTITY_KEY, value_json=value, updated_at=to_db(now)
                )
                conn.execute(
                    stmt.on_conflict_do_update(
                        index_elements=[app_setting.c.key],
                        set_={"value_json": value, "updated_at": to_db(now)},
                    )
                )
        finally:
            conn.close()
