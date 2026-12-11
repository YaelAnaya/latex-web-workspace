"""Installation secret used by ``POST /auth/bootstrap``."""

from __future__ import annotations

import logging
import os
import secrets
import stat
from pathlib import Path

log = logging.getLogger(__name__)

MAX_SECRET_FILE_BYTES = 4096
MIN_SECRET_LENGTH = 32


class FileBootstrapSecret:
    """Reads the secret on every call so rotation does not require a restart."""

    def __init__(self, path: Path) -> None:
        self._path = Path(path)

    @property
    def path(self) -> Path:
        return self._path

    def read(self) -> str | None:
        try:
            with open(self._path, "rb") as fh:
                raw = fh.read(MAX_SECRET_FILE_BYTES + 1)
        except OSError:
            return None
        if len(raw) > MAX_SECRET_FILE_BYTES:
            log.warning("bootstrap secret file is too large; bootstrap disabled")
            return None
        try:
            value = raw.decode("utf-8").strip()
        except UnicodeDecodeError:
            return None
        if len(value) < MIN_SECRET_LENGTH:
            log.warning(
                "bootstrap secret is shorter than %d characters; bootstrap disabled",
                MIN_SECRET_LENGTH,
            )
            return None
        return value

    def permissions_too_open(self) -> bool | None:
        try:
            mode = os.stat(self._path).st_mode
        except OSError:
            return None
        return bool(mode & (stat.S_IRWXG | stat.S_IRWXO))


def ensure_dev_bootstrap_secret(path: Path) -> bool:
    """DEV_MODE only: create a random secret (0600) if the file is missing. Returns True if new."""
    path = Path(path)
    if path.exists():
        return False
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        os.write(fd, (secrets.token_urlsafe(32) + "\n").encode("ascii"))
    finally:
        os.close(fd)
    return True
