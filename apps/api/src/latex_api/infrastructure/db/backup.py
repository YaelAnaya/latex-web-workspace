"""Online SQLite backup using the sqlite3 backup API (safe with WAL)."""

from __future__ import annotations

import contextlib
import os
import sqlite3
from pathlib import Path

from .engine import BUSY_TIMEOUT_MS


def backup_database(source: Path, destination: Path) -> Path:
    """Copy a consistent snapshot of ``source`` to ``destination`` (must not exist).

    Writes to a temporary file in the destination directory, then renames atomically.
    """
    source = Path(source)
    destination = Path(destination)
    if destination.exists():
        raise FileExistsError(f"backup destination already exists: {destination.name}")
    if not source.exists():
        raise FileNotFoundError("database does not exist")
    destination.parent.mkdir(parents=True, exist_ok=True)
    tmp = destination.with_name(f".{destination.name}.partial")
    with contextlib.suppress(FileNotFoundError):
        tmp.unlink()
    src = sqlite3.connect(str(source), timeout=BUSY_TIMEOUT_MS / 1000)
    try:
        dst = sqlite3.connect(str(tmp))
        try:
            src.backup(dst)
            dst.execute("PRAGMA journal_mode=DELETE")
            dst.commit()
        finally:
            dst.close()
    finally:
        src.close()
    os.chmod(tmp, 0o600)
    os.replace(tmp, destination)
    return destination


class RestoreError(ValueError):
    """The backup file cannot be restored (not a database, corrupt, or from a newer version)."""


def _check_restorable(source: Path) -> str | None:
    """Validate a backup before it replaces anything; return its schema revision."""
    from alembic.script import ScriptDirectory
    from alembic.util import CommandError

    from . import migrate

    try:
        conn = sqlite3.connect(f"{source.resolve().as_uri()}?mode=ro", uri=True)
    except sqlite3.Error as exc:
        raise RestoreError(f"cannot open backup: {exc}") from None
    try:
        try:
            integrity = conn.execute("PRAGMA integrity_check").fetchone()
            has_version = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='alembic_version'"
            ).fetchone()
            row = (
                conn.execute("SELECT version_num FROM alembic_version").fetchone()
                if has_version
                else None
            )
        except sqlite3.DatabaseError as exc:
            raise RestoreError(f"not a valid SQLite database: {exc}") from None
    finally:
        conn.close()
    if integrity != ("ok",):
        raise RestoreError(f"integrity check failed: {integrity[0] if integrity else 'no result'}")
    if row is None:
        raise RestoreError("not a latexws database (no schema revision)")
    revision = str(row[0])
    try:
        known = ScriptDirectory.from_config(migrate.alembic_config()).get_revision(revision)
    except CommandError:
        known = None
    if known is None:
        raise RestoreError(
            f"schema revision {revision!r} is unknown to this version (backup from a newer "
            "release?); restore it with that release or newer"
        )
    return revision


def restore_database(source: Path, destination: Path) -> dict[str, str | None]:
    """Replace ``destination`` with a validated copy of the backup ``source``.

    The instance must be stopped: nothing may hold ``destination`` open. The current database,
    if any, is first kept as ``<name>.pre-restore-<UTC timestamp>`` next to it (consistent copy,
    WAL included). Stale ``-wal``/``-shm`` files are removed before the swap so SQLite never
    replays an old WAL over the restored file. Pending migrations run on the next start.
    """
    from datetime import UTC, datetime

    source = Path(source)
    destination = Path(destination)
    if not source.is_file():
        raise FileNotFoundError("backup file does not exist")
    revision = _check_restorable(source)
    destination.parent.mkdir(parents=True, exist_ok=True)
    previous: Path | None = None
    if destination.exists():
        stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
        previous = backup_database(
            destination, destination.with_name(f"{destination.name}.pre-restore-{stamp}")
        )
    tmp = destination.with_name(f".{destination.name}.restoring")
    with contextlib.suppress(FileNotFoundError):
        tmp.unlink()
    src = sqlite3.connect(f"{source.resolve().as_uri()}?mode=ro", uri=True)
    try:
        dst = sqlite3.connect(str(tmp))
        try:
            src.backup(dst)
            dst.execute("PRAGMA journal_mode=DELETE")
            dst.commit()
        finally:
            dst.close()
    finally:
        src.close()
    os.chmod(tmp, 0o600)
    for suffix in ("-wal", "-shm"):
        with contextlib.suppress(FileNotFoundError):
            destination.with_name(destination.name + suffix).unlink()
    os.replace(tmp, destination)
    return {"revision": revision, "previous": str(previous) if previous else None}
