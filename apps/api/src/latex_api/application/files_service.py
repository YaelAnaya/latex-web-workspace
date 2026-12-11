"""Project tree and file operations (M2-02, FR-01).

* Lazy listing: one directory per call, directories first, natural order, opaque cursor.
  Symlinks, reserved names (``.git``, ``.latexws``) and our temp files are never listed;
  LaTeX auxiliary outputs are hidden unless ``include_aux``.
* ``POST`` creates a directory or uploads an asset; it never overwrites.
* Rename/delete need a precondition: the file's ``diskHash`` or the directory's manifest hash
  (``GET …/files/manifest``). Delete also needs ``confirm=true``.
* Every mutation runs under the per-project lock, informs the watcher (dedupe) and publishes an
  event with ``origin``.
* Browser mutations carry the editor lease ``generation``: while a lease is active only its
  holder may create, rename or delete (``409 LEASE_CONFLICT``), and rename/delete never touch a
  path with another generation's recovery draft (``409 DRAFT_RECOVERY_PENDING``). Other
  principals are refused while the editor has the path dirty or drafted (``DIRTY_DOCUMENT``).
"""

from __future__ import annotations

import base64
import json
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, BinaryIO

from latex_api.domain.auth import Principal, PrincipalKind, Requirement, Scope
from latex_api.domain.errors import (
    InvalidInput,
    NotFound,
    PayloadTooLarge,
    PreconditionFailed,
    PreconditionRequired,
)
from latex_api.domain.files import (
    MAX_ASSET_BYTES,
    MAX_MANIFEST_ENTRIES,
    ChangeTracker,
    FileKind,
    NodeInfo,
    ProjectFilesystem,
    asset_media_type,
    is_aux_output,
    manifest_hash,
    natural_key,
    origin_for,
    sha256_hex,
)
from latex_api.domain.ports import Clock, EventPublisher, UnitOfWorkFactory

from .context import CallContext
from .guard import Guard
from .pending_edits import (
    assert_browser_may_restructure,
    assert_lease_holder,
    assert_no_pending_edits,
    load_project,
)
from .project_locks import ProjectLocks

MAX_PAGE = 200


@dataclass(frozen=True, slots=True)
class ManifestView:
    path: str
    kind: FileKind
    hash: str
    entry_count: int


@dataclass(frozen=True, slots=True)
class AssetContent:
    path: str
    data: bytes
    disk_hash: str
    media_type: str
    inline: bool
    filename: str


def _sort_key(node: NodeInfo) -> tuple[int, Any]:
    return (0 if node.kind is FileKind.DIR else 1, natural_key(node.name))


def _encode_cursor(node: NodeInfo) -> str:
    raw = json.dumps([node.kind is FileKind.DIR, node.name], ensure_ascii=False).encode()
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _decode_cursor(cursor: str) -> tuple[int, Any]:
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4))
        is_dir, name = json.loads(raw.decode("utf-8"))
        if not isinstance(is_dir, bool) or not isinstance(name, str):
            raise ValueError
    except (ValueError, TypeError, UnicodeDecodeError) as exc:
        raise InvalidInput("Invalid cursor", code="CURSOR_INVALID") from exc
    return (0 if is_dir else 1, natural_key(name))


class FilesService:
    def __init__(
        self,
        *,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        guard: Guard,
        fs: ProjectFilesystem,
        events: EventPublisher,
        locks: ProjectLocks,
        tracker: ChangeTracker,
        max_asset_bytes: int = MAX_ASSET_BYTES,
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._guard = guard
        self._fs = fs
        self._events = events
        self._locks = locks
        self._tracker = tracker
        self._max_asset = max_asset_bytes

    # -- helpers -------------------------------------------------------------------

    def _root(self, project_id: str) -> str:
        with self._uow() as uow:
            return load_project(uow, project_id).root_relative_path

    def _read(self, ctx: CallContext, project_id: str, action: str) -> Principal:
        return self._guard.require(
            ctx, Requirement(scopes=(Scope.PROJECT_READ,), project_id=project_id), action=action
        )

    def _write(self, ctx: CallContext, project_id: str, action: str) -> Principal:
        return self._guard.require(
            ctx,
            Requirement(scopes=(Scope.FILES_WRITE,), human=True, project_id=project_id),
            action=action,
        )

    def _check_pending(
        self,
        principal: Principal,
        project_id: str,
        paths: Sequence[str],
        *,
        generation: str | None,
    ) -> None:
        """Rename/delete guard: editor lease + dirty buffers + pending recovery drafts."""
        with self._uow() as uow:
            now = self._clock.now()
            if principal.kind is PrincipalKind.BROWSER:
                assert_browser_may_restructure(uow, project_id, paths, generation, now)
            else:
                assert_no_pending_edits(uow, principal, project_id, paths, now, recursive=True)

    def _check_lease(self, principal: Principal, project_id: str, generation: str | None) -> None:
        """Create guard: a browser tab without the active lease may not change the tree."""
        if principal.kind is not PrincipalKind.BROWSER:
            return
        with self._uow() as uow:
            assert_lease_holder(uow, project_id, generation, self._clock.now())

    def _audit(self, ctx: CallContext, project_id: str, action: str, **metadata: Any) -> None:
        with self._uow(write=True) as uow:
            self._guard.record(uow, ctx, action=action, project_id=project_id, metadata=metadata)
            uow.commit()

    def _current_hash(self, root: str, node: NodeInfo) -> str:
        if node.kind is FileKind.DIR:
            entries = self._fs.manifest(root, node.path, max_entries=MAX_MANIFEST_ENTRIES)
            return manifest_hash(entries)
        digest = self._fs.hash_file(root, node.path)
        if digest is None:
            raise NotFound("Path does not exist", code="PATH_NOT_FOUND")
        return digest

    def _check_precondition(
        self, root: str, node: NodeInfo, base_hash: str | None, manifest: str | None
    ) -> str:
        expected = manifest if node.kind is FileKind.DIR else base_hash
        if expected is None:
            field = "manifestHash" if node.kind is FileKind.DIR else "baseHash"
            raise PreconditionRequired(f"{field} is required for this operation")
        current = self._current_hash(root, node)
        if current != expected:
            raise PreconditionFailed(
                "The file or directory changed on disk", extensions={"currentHash": current}
            )
        return current

    # -- queries -------------------------------------------------------------------

    def list_files(
        self,
        ctx: CallContext,
        project_id: str,
        *,
        parent: str,
        cursor: str | None,
        limit: int,
        include_aux: bool = False,
    ) -> tuple[str, list[NodeInfo], str | None]:
        self._read(ctx, project_id, "files.list")
        parent = self._fs.normalize(parent, allow_empty=True)
        after = _decode_cursor(cursor) if cursor else None
        limit = max(1, min(limit, MAX_PAGE))
        nodes = self._fs.list_dir(self._root(project_id), parent)
        if not include_aux:
            nodes = [n for n in nodes if n.kind is FileKind.DIR or not is_aux_output(n.name)]
        nodes.sort(key=_sort_key)
        if after is not None:
            nodes = [n for n in nodes if _sort_key(n) > after]
        page = nodes[:limit]
        next_cursor = _encode_cursor(page[-1]) if len(nodes) > limit and page else None
        return parent, page, next_cursor

    def get_manifest(self, ctx: CallContext, project_id: str, path: str) -> ManifestView:
        self._read(ctx, project_id, "files.manifest")
        rel = self._fs.normalize(path, allow_empty=True)
        root = self._root(project_id)
        if rel == "":
            entries = self._fs.manifest(root, "", max_entries=MAX_MANIFEST_ENTRIES)
            return ManifestView("", FileKind.DIR, manifest_hash(entries), len(entries))
        node = self._fs.stat(root, rel)
        if node is None:
            raise NotFound("Path does not exist", code="PATH_NOT_FOUND")
        if node.kind is FileKind.DIR:
            entries = self._fs.manifest(root, rel, max_entries=MAX_MANIFEST_ENTRIES)
            return ManifestView(rel, FileKind.DIR, manifest_hash(entries), len(entries))
        return ManifestView(rel, FileKind.FILE, self._current_hash(root, node), 1)

    def read_asset(self, ctx: CallContext, project_id: str, path: str) -> AssetContent:
        self._read(ctx, project_id, "files.asset")
        rel = self._fs.normalize(path)
        data = self._fs.read_file(self._root(project_id), rel, max_bytes=self._max_asset)
        if data is None:
            raise NotFound("Asset not found", code="PATH_NOT_FOUND")
        name = rel.rsplit("/", 1)[-1]
        media, inline = asset_media_type(name)
        return AssetContent(rel, data, sha256_hex(data), media, inline, name)

    # -- commands ------------------------------------------------------------------

    def create_directory(
        self, ctx: CallContext, project_id: str, path: str, *, generation: str | None = None
    ) -> NodeInfo:
        principal = self._write(ctx, project_id, "files.mkdir")
        rel = self._fs.normalize(path)
        root = self._root(project_id)
        with self._locks.hold(project_id):
            self._check_lease(principal, project_id, generation)
            self._fs.make_dir(root, rel)
            self._tracker.note_dir_created(project_id, rel)
            node = self._fs.stat(root, rel)
        assert node is not None
        self._events.publish(
            project_id,
            "file.created",
            {"path": rel, "kind": "dir", "origin": origin_for(principal).value},
        )
        return node

    def upload_asset(
        self,
        ctx: CallContext,
        project_id: str,
        path: str,
        stream: BinaryIO,
        *,
        generation: str | None = None,
    ) -> NodeInfo:
        principal = self._write(ctx, project_id, "files.upload")
        rel = self._fs.normalize(path)
        root = self._root(project_id)
        with self._locks.hold(project_id):
            self._check_lease(principal, project_id, generation)
            try:
                digest, size = self._fs.create_file_from_stream(
                    root, rel, stream, max_bytes=self._max_asset
                )
            except PayloadTooLarge as exc:
                raise PayloadTooLarge(
                    "The asset exceeds the size limit", code="ASSET_TOO_LARGE"
                ) from exc
            self._tracker.note_written(project_id, rel, digest)
            node = self._fs.stat(root, rel)
        assert node is not None
        self._audit(ctx, project_id, "files.upload", path=rel, size=size, hash=digest)
        self._events.publish(
            project_id,
            "file.created",
            {
                "path": rel,
                "kind": node.kind.value,
                "diskHash": digest,
                "origin": origin_for(principal).value,
            },
        )
        return node

    def rename(
        self,
        ctx: CallContext,
        project_id: str,
        *,
        source: str,
        target: str,
        base_hash: str | None,
        manifest: str | None,
        generation: str | None = None,
    ) -> NodeInfo:
        principal = self._write(ctx, project_id, "files.rename")
        src = self._fs.normalize(source)
        dst = self._fs.normalize(target)
        if src == dst:
            raise InvalidInput("Source and target are the same", code="RENAME_NOOP")
        root = self._root(project_id)
        with self._locks.hold(project_id):
            self._check_pending(principal, project_id, [src, dst], generation=generation)
            node = self._fs.stat(root, src)
            if node is None:
                raise NotFound("Path does not exist", code="PATH_NOT_FOUND")
            digest = self._check_precondition(root, node, base_hash, manifest)
            self._fs.rename(root, src, dst)
            self._tracker.note_renamed(project_id, src, dst)
            moved = self._fs.stat(root, dst)
        assert moved is not None
        self._audit(ctx, project_id, "files.rename", source=src, target=dst, kind=node.kind.value)
        self._events.publish(
            project_id,
            "file.renamed",
            {
                "from": src,
                "to": dst,
                "kind": moved.kind.value,
                "diskHash": None if node.kind is FileKind.DIR else digest,
                "origin": origin_for(principal).value,
            },
        )
        return moved

    def delete(
        self,
        ctx: CallContext,
        project_id: str,
        *,
        path: str,
        expected_hash: str | None,
        confirm: bool,
        generation: str | None = None,
    ) -> None:
        principal = self._write(ctx, project_id, "files.delete")
        rel = self._fs.normalize(path)
        if not confirm:
            raise InvalidInput("Deletion requires confirm=true", code="CONFIRMATION_REQUIRED")
        root = self._root(project_id)
        with self._locks.hold(project_id):
            self._check_pending(principal, project_id, [rel], generation=generation)
            node = self._fs.stat(root, rel)
            if node is None:
                raise NotFound("Path does not exist", code="PATH_NOT_FOUND")
            self._check_precondition(root, node, expected_hash, expected_hash)
            self._fs.delete(root, rel)
            self._tracker.note_deleted(project_id, rel)
        self._audit(ctx, project_id, "files.delete", path=rel, kind=node.kind.value)
        self._events.publish(
            project_id,
            "file.deleted",
            {"path": rel, "kind": node.kind.value, "origin": origin_for(principal).value},
        )
