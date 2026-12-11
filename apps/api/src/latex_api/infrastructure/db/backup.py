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
