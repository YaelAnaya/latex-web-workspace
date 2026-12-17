"""SQLite engine with per-connection PRAGMAs and explicit transaction control."""

from __future__ import annotations

import unicodedata
from pathlib import Path
from typing import Any

from sqlalchemy import URL, Engine, create_engine, event

BUSY_TIMEOUT_MS = 5000
#: SQL function ``lws_fold(text)``: NFC + casefold, for case-insensitive search beyond ASCII.
FOLD_FUNCTION = "lws_fold"
_BEGIN_MODES = {"DEFERRED", "IMMEDIATE"}


def create_sqlite_engine(db_path: Path) -> Engine:
    """Create the engine. Does not touch the filesystem until first use.

    * ``foreign_keys=ON``, ``journal_mode=WAL`` and ``busy_timeout=5000`` on every connection.
    * The sqlite3 driver's legacy implicit transactions are disabled and SQLAlchemy emits
      ``BEGIN`` itself, so DDL is transactional and writers can request ``BEGIN IMMEDIATE``
      via ``connection.execution_options(sqlite_begin="IMMEDIATE")``.
    * ``lws_fold(text)`` (deterministic) folds case and Unicode normalisation for searches.
    """
    url = URL.create("sqlite", database=str(db_path))
    engine = create_engine(
        url,
        connect_args={"check_same_thread": False, "timeout": BUSY_TIMEOUT_MS / 1000},
    )

    @event.listens_for(engine, "connect")
    def _on_connect(dbapi_connection: Any, _record: Any) -> None:
        dbapi_connection.isolation_level = None
        dbapi_connection.create_function(FOLD_FUNCTION, 1, _fold, deterministic=True)
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute(f"PRAGMA busy_timeout={BUSY_TIMEOUT_MS}")
            cursor.execute("PRAGMA journal_mode=WAL")
        finally:
            cursor.close()

    @event.listens_for(engine, "begin")
    def _on_begin(conn: Any) -> None:
        mode = str(conn.get_execution_options().get("sqlite_begin", "DEFERRED")).upper()
        if mode not in _BEGIN_MODES:
            mode = "DEFERRED"
        conn.exec_driver_sql(f"BEGIN {mode}")

    return engine


def _fold(value: object) -> str | None:
    if value is None:
        return None
    return unicodedata.normalize("NFC", str(value)).casefold()
