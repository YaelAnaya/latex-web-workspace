"""Projects-root filesystem adapter (project roots, directory browsing, templates)."""

from __future__ import annotations

import contextlib
import os
import stat
from collections.abc import Mapping, Sequence
from pathlib import Path

from latex_api.domain.errors import Conflict, DomainError, NotFound
from latex_api.domain.ports import DirectoryEntry, RootInspection

from .safe_paths import SafeRoot, UnsafePath, join_parts, validate_relative_path


class LocalProjectsRootFilesystem:
    def __init__(self, projects_root: Path) -> None:
        self._root = SafeRoot(projects_root)

    @property
    def safe_root(self) -> SafeRoot:
        return self._root

    def ensure_available(self) -> None:
        self._root.real_root()

    def normalize(self, relative_path: str, *, allow_empty: bool = False) -> str:
        return join_parts(validate_relative_path(relative_path, allow_empty=allow_empty))

    def inspect_root(self, relative_path: str) -> RootInspection:
        parts = validate_relative_path(relative_path)
        kind = self._root.kind_of(parts)
        if kind is None:
            return RootInspection(exists=False, is_empty=True, has_main_tex=False)
        if kind == "symlink":
            raise UnsafePath("Symbolic links are not allowed", code="PATH_SYMLINK")
        if kind != "dir":
            raise UnsafePath("Path is not a directory", code="PATH_NOT_DIRECTORY")
        with self._root.open_dir(parts) as fd:
            names = os.listdir(fd)
            main = self._root.lstat_child(fd, "main.tex")
        return RootInspection(
            exists=True,
            is_empty=not names,
            has_main_tex=main is not None and stat.S_ISREG(main.st_mode),
        )

    def create_project_from_template(self, relative_path: str, files: Mapping[str, bytes]) -> bool:
        parts = validate_relative_path(relative_path)
        parent, name = parts[:-1], parts[-1]
        with contextlib.ExitStack() as stack:
            try:
                parent_fd = stack.enter_context(self._root.open_dir(parent))
            except NotFound as exc:
                raise NotFound("Parent directory does not exist", code="PARENT_NOT_FOUND") from exc
            created = False
            try:
                os.mkdir(name, 0o755, dir_fd=parent_fd)
                created = True
            except FileExistsError:
                pass
            try:
                self._populate(parent_fd, name, files, require_empty=not created)
            except BaseException:
                if created:
                    with contextlib.suppress(OSError):
                        os.rmdir(name, dir_fd=parent_fd)
                raise
            if created:
                with contextlib.suppress(OSError):
                    os.fsync(parent_fd)
            return created
        raise AssertionError("unreachable")  # pragma: no cover

    def _populate(
        self, parent_fd: int, name: str, files: Mapping[str, bytes], *, require_empty: bool
    ) -> None:
        try:
            dir_fd = self._root.open_child_dir(parent_fd, name)
        except OSError as exc:
            raise self._root.classify_open_error(exc, parent_fd, name) from None
        try:
            if require_empty and os.listdir(dir_fd):
                raise Conflict("Target directory is not empty", code="DIRECTORY_NOT_EMPTY")
            written: list[str] = []
            try:
                for file_name, content in files.items():
                    self._root.write_new_file(dir_fd, file_name, content)
                    written.append(file_name)
                os.fsync(dir_fd)
            except BaseException:
                for file_name in written:
                    with contextlib.suppress(OSError):
                        os.unlink(file_name, dir_fd=dir_fd)
                raise
        finally:
            os.close(dir_fd)

    def remove_created_project(
        self, relative_path: str, files: Sequence[str], *, remove_dir: bool
    ) -> None:
        """Best-effort rollback of :meth:`create_project_from_template`."""
        parts = validate_relative_path(relative_path)
        try:
            with self._root.open_dir(parts) as fd:
                for file_name in files:
                    with contextlib.suppress(OSError):
                        os.unlink(file_name, dir_fd=fd)
            if remove_dir:
                with self._root.open_dir(parts[:-1]) as parent_fd:
                    with contextlib.suppress(OSError):
                        os.rmdir(parts[-1], dir_fd=parent_fd)
        except DomainError:
            return

    def root_available(self, relative_path: str) -> bool:
        try:
            return self._root.kind_of(validate_relative_path(relative_path)) == "dir"
        except DomainError:
            return False

    def is_regular_file(self, root_relative_path: str, file_path: str) -> bool:
        parts = validate_relative_path(root_relative_path) + validate_relative_path(file_path)
        try:
            return self._root.kind_of(parts) == "file"
        except DomainError:
            return False

    def list_directories(
        self, parent: str, *, after: str | None, limit: int
    ) -> tuple[list[DirectoryEntry], bool]:
        parts = validate_relative_path(parent, allow_empty=True)
        names = self._root.list_subdirectories(parts)
        if after is not None:
            names = [n for n in names if n > after]
        page = names[: limit + 1]
        has_more = len(page) > limit
        prefix = join_parts(parts)
        entries = [
            DirectoryEntry(name=n, relative_path=f"{prefix}/{n}" if prefix else n)
            for n in page[:limit]
        ]
        return entries, has_more
