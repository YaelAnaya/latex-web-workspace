"""Filesystem checks for the LSP use cases, built on :mod:`..fs.safe_paths`."""

from __future__ import annotations

from pathlib import Path

from latex_api.domain.errors import InvalidInput
from latex_api.infrastructure.fs.safe_paths import SafeRoot, validate_relative_path


class LspProjectPaths:
    def __init__(self, projects_root: Path) -> None:
        self._safe = SafeRoot(projects_root)

    def project_root(self, root_relative_path: str) -> Path:
        """Real path of the project directory (no symlinks, must exist)."""
        return self._safe.resolve_dir(validate_relative_path(root_relative_path))

    @staticmethod
    def normalize(path: str) -> str:
        return "/".join(validate_relative_path(path))

    def check_document_path(self, root_relative_path: str, path: str) -> str:
        """Validate a client document path; it may not exist yet but must not be a
        directory, symlink or special file, and its parents must be real directories."""
        parts = validate_relative_path(path)
        kind = self._safe.kind_of(validate_relative_path(root_relative_path) + parts)
        if kind not in (None, "file"):
            raise InvalidInput("Path is not a regular file", code="PATH_NOT_FILE")
        return "/".join(parts)
