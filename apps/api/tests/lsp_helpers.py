"""Shared helpers for LSP tests (unique module name, like ``api_helpers``)."""

from __future__ import annotations

import os
from pathlib import Path

from api_helpers import REPO_ROOT

THESIS = REPO_ROOT / "tests" / "fixtures" / "projects" / "thesis"


def _find_texlab() -> Path | None:
    candidates = [
        os.environ.get("LATEXWS_TEXLAB_PATH"),
        str(REPO_ROOT / ".data" / "bin" / "texlab"),
    ]
    for candidate in candidates:
        if candidate and os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return Path(candidate)
    return None


TEXLAB = _find_texlab()
TEXLAB_SKIP_REASON = (
    "TexLab 5.26.0 not found: run scripts/fetch-texlab.sh or set LATEXWS_TEXLAB_PATH"
)
