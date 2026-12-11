from __future__ import annotations

import re
import sqlite3
from pathlib import Path

import pytest
from api_helpers import REPO_ROOT
from sqlalchemy import inspect

from latex_api.infrastructure.db import migrate
from latex_api.infrastructure.db.backup import backup_database
from latex_api.infrastructure.db.engine import create_sqlite_engine
from latex_api.infrastructure.db.tables import metadata

SCHEMA_SQL = REPO_ROOT / "docs" / "schema.sql"


def _normalize(sql: str) -> str:
    return re.sub(r"\s+", " ", sql).strip()


def _master(conn: sqlite3.Connection) -> list[tuple[str, str, str, str]]:
    rows = conn.execute(
        "SELECT type, name, tbl_name, sql FROM sqlite_master "
        "WHERE name NOT LIKE 'sqlite_%' AND name != 'alembic_version' ORDER BY type, name"
    ).fetchall()
    return [(t, n, tb, _normalize(s or "")) for t, n, tb, s in rows]


@pytest.fixture
def engine(tmp_path: Path):
    eng = create_sqlite_engine(tmp_path / "db.sqlite")
    yield eng
    eng.dispose()


def test_upgrade_reproduces_reference_ddl(engine, tmp_path: Path) -> None:
    migrate.upgrade(engine)
    reference = sqlite3.connect(tmp_path / "ref.sqlite")
    reference.executescript(SCHEMA_SQL.read_text())
    migrated = sqlite3.connect(tmp_path / "db.sqlite")
    expected = _master(reference)
    assert len(expected) == 17  # 14 tables + 3 indexes (autoindexes excluded)
    assert _master(migrated) == expected
    assert migrate.current_revision(engine) == migrate.head_revision() == "0001_initial"


def test_core_tables_match_migrated_columns(engine) -> None:
    migrate.upgrade(engine)
    insp = inspect(engine)
    for table in metadata.tables.values():
        reflected = {c["name"] for c in insp.get_columns(table.name)}
        assert reflected == {c.name for c in table.columns}, table.name


def test_pragmas_applied_per_connection(engine) -> None:
    migrate.upgrade(engine)
    for _ in range(2):
        with engine.connect() as conn:
            assert conn.exec_driver_sql("PRAGMA foreign_keys").scalar() == 1
            assert conn.exec_driver_sql("PRAGMA journal_mode").scalar() == "wal"
            assert conn.exec_driver_sql("PRAGMA busy_timeout").scalar() == 5000


def test_foreign_keys_enforced(engine) -> None:
    migrate.upgrade(engine)
    with engine.connect() as conn, pytest.raises(Exception, match="FOREIGN KEY"):
        with conn.begin():
            conn.exec_driver_sql("INSERT INTO project_settings(project_id) VALUES ('missing')")


def test_downgrade_and_reupgrade(engine) -> None:
    migrate.upgrade(engine)
    migrate.downgrade(engine, "base")
    with engine.connect() as conn:
        names = (
            conn.exec_driver_sql(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
            )
            .scalars()
            .all()
        )
    assert set(names) <= {"alembic_version"}
    migrate.upgrade(engine)
    migrate.upgrade(engine)  # idempotent at head
    assert migrate.current_revision(engine) == "0001_initial"


def test_restart_keeps_data(tmp_path: Path) -> None:
    eng = create_sqlite_engine(tmp_path / "db.sqlite")
    migrate.upgrade(eng)
    with eng.begin() as conn:
        conn.exec_driver_sql(
            "INSERT INTO app_setting(key, value_json, updated_at) VALUES ('k', '{}', 'now')"
        )
    eng.dispose()
    eng2 = create_sqlite_engine(tmp_path / "db.sqlite")
    migrate.upgrade(eng2)
    with eng2.connect() as conn:
        assert conn.exec_driver_sql("SELECT count(*) FROM app_setting").scalar() == 1
    eng2.dispose()


def test_backup_uses_consistent_copy(engine, tmp_path: Path) -> None:
    migrate.upgrade(engine)
    with engine.begin() as conn:
        conn.exec_driver_sql(
            "INSERT INTO app_setting(key, value_json, updated_at) VALUES ('a', '[1]', 'now')"
        )
    # keep a connection open (WAL not checkpointed) while backing up
    with engine.connect():
        out = backup_database(tmp_path / "db.sqlite", tmp_path / "backups" / "b.sqlite")
    copy = sqlite3.connect(out)
    assert copy.execute("SELECT value_json FROM app_setting WHERE key='a'").fetchone() == ("[1]",)
    assert copy.execute("PRAGMA integrity_check").fetchone() == ("ok",)
    with pytest.raises(FileExistsError):
        backup_database(tmp_path / "db.sqlite", out)
