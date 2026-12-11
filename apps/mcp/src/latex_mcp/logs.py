"""Logging setup. stdout is the JSON-RPC channel, so every log record goes to stderr.

:func:`configure_logging` must run before anything else in the process (it is the first call
of :func:`latex_mcp.server.main`). The bearer token is registered with :func:`add_secret` and
scrubbed from every record by :class:`RedactingFilter`, in addition to never being logged.
"""

from __future__ import annotations

import logging
import re
import sys

_secrets: set[str] = set()
_BEARER_RE = re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._~+/=-]{8,}")
REDACTED = "[REDACTED]"


def add_secret(secret: str | None) -> None:
    if secret and len(secret) >= 8:
        _secrets.add(secret)


class RedactingFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        try:
            message = record.getMessage()
        except Exception:  # noqa: BLE001 - a broken format string must never kill logging
            return True
        scrubbed = redact(message)
        if scrubbed != message:
            record.msg = scrubbed
            record.args = None
        return True


def redact(text: str) -> str:
    for secret in _secrets:
        text = text.replace(secret, REDACTED)
    return _BEARER_RE.sub(rf"\1{REDACTED}", text)


def configure_logging(level: str = "WARNING") -> None:
    """Route all logging to stderr with redaction (idempotent)."""
    handler = logging.StreamHandler(sys.stderr)
    handler.setFormatter(logging.Formatter("latexws-mcp %(levelname)s %(name)s: %(message)s"))
    handler.addFilter(RedactingFilter())
    root = logging.getLogger()
    for existing in list(root.handlers):
        root.removeHandler(existing)
    root.addHandler(handler)
    root.setLevel(level)
    # the HTTP client logs every request at INFO; keep that out of normal operation
    for noisy in ("httpx", "httpcore"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    logging.captureWarnings(True)
