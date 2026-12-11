"""Logging setup. stdout is the JSON-RPC channel, so every log record goes to stderr.

:func:`configure_logging` must run before anything else in the process (it is the first call
of :func:`latex_mcp.server.main`). There are no credentials in this process (ADR-0006), so no
redaction is needed; the point of this module is stdout protection.
"""

from __future__ import annotations

import logging
import sys


def configure_logging(level: str = "WARNING") -> None:
    """Route all logging to stderr (idempotent)."""
    handler = logging.StreamHandler(sys.stderr)
    handler.setFormatter(logging.Formatter("latexws-mcp %(levelname)s %(name)s: %(message)s"))
    root = logging.getLogger()
    for existing in list(root.handlers):
        root.removeHandler(existing)
    root.addHandler(handler)
    root.setLevel(level)
    # the HTTP client logs every request at INFO; keep that out of normal operation
    for noisy in ("httpx", "httpcore"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    logging.captureWarnings(True)
