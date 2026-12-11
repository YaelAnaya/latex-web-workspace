"""SyncTeX queries (forward and inverse) against the scratch of a retained build."""

from __future__ import annotations

import gzip
import math
import posixpath
import re
from collections.abc import Collection
from dataclasses import dataclass
from pathlib import Path

from latexws_contracts import spool

from .pdfpage import PageBox, synctex_to_user_space

MAX_RESULTS = 64
COORD_LIMIT = 1e7
PREAMBLE_LIMIT = 4 * 1024 * 1024  # decompressed bytes inspected when reading recorded inputs


class SyncQueryError(Exception):
    def __init__(self, code: spool.ErrorCode, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def forward_argv(line_1based: int, column: int, source: Path, pdf: Path) -> list[str]:
    if line_1based < 1 or column < 0:
        raise SyncQueryError(spool.ErrorCode.INVALID_SYNC_REQUEST, "bad position")
    return ["synctex", "view", "-i", f"{line_1based}:{column}:{source}", "-o", str(pdf)]


def inverse_argv(page: int, sx: float, sy: float, pdf: Path) -> list[str]:
    if page < 1 or not (math.isfinite(sx) and math.isfinite(sy)):
        raise SyncQueryError(spool.ErrorCode.INVALID_SYNC_REQUEST, "bad coordinates")
    if abs(sx) > COORD_LIMIT or abs(sy) > COORD_LIMIT:
        raise SyncQueryError(spool.ErrorCode.INVALID_SYNC_REQUEST, "coordinates out of range")
    return ["synctex", "edit", "-o", f"{page}:{sx:.4f}:{sy:.4f}:{pdf}"]


_KV = re.compile(r"^(?P<key>[A-Za-z]+):(?P<value>.*)$")


def _records(output: str, first_key: str) -> list[dict[str, str]]:
    """Split ``synctex`` output into records, each starting at ``first_key``."""
    records: list[dict[str, str]] = []
    current: dict[str, str] | None = None
    inside = False
    for raw in output.splitlines():
        line = raw.rstrip("\r")
        if line.startswith("SyncTeX result begin"):
            inside = True
            continue
        if line.startswith("SyncTeX result end"):
            break
        if not inside:
            continue
        m = _KV.match(line)
        if not m:
            continue
        key, value = m.group("key"), m.group("value")
        if key == first_key:
            current = {}
            records.append(current)
        if current is not None:
            current.setdefault(key, value)
    return records


def _float(record: dict[str, str], key: str) -> float:
    value = float(record[key])
    if not math.isfinite(value):
        raise ValueError(key)
    return value


def parse_view_output(output: str, media_for_page: dict[int, PageBox]) -> list[spool.SyncBox]:
    """Records of ``synctex view`` -> PDF user-space boxes."""
    boxes: list[spool.SyncBox] = []
    for record in _records(output, "Output"):
        try:
            page = int(record["Page"])
            h, v = _float(record, "h"), _float(record, "v")
            width, height = _float(record, "W"), _float(record, "H")
        except (KeyError, ValueError):
            continue
        media = media_for_page.get(page)
        if media is None or width < 0 or height < 0:
            continue
        x, y, w, hh = synctex_to_user_space(h, v, width, height, media)
        box = spool.SyncBox(page=page, x=round(x, 3), y=round(y, 3), width=w, height=hh)
        if box not in boxes:
            boxes.append(box)
        if len(boxes) >= MAX_RESULTS:
            break
    return boxes


def view_pages(output: str) -> set[int]:
    pages: set[int] = set()
    for record in _records(output, "Output"):
        try:
            pages.add(int(record["Page"]))
        except (KeyError, ValueError):
            continue
    return pages


@dataclass(frozen=True, slots=True)
class EditRecord:
    input: str
    line: int  # 1-based
    column: int  # -1 when unknown


def parse_edit_output(output: str) -> list[EditRecord]:
    records: list[EditRecord] = []
    for record in _records(output, "Output"):
        try:
            records.append(
                EditRecord(
                    input=record["Input"], line=int(record["Line"]), column=int(record["Column"])
                )
            )
        except (KeyError, ValueError):
            continue
    return records


def map_input_to_manifest(
    name: str, src_roots: Collection[str], manifest_paths: Collection[str]
) -> str | None:
    """Map an ``Input:`` path from SyncTeX to a manifest-relative path, or None if outside."""
    if "\x00" in name:
        return None
    if not name.startswith("/"):
        candidate = posixpath.normpath(name)
    else:
        normalized = posixpath.normpath(name)
        for root in sorted(src_roots, key=len, reverse=True):
            root = root.rstrip("/")
            if normalized.startswith(root + "/"):
                candidate = normalized[len(root) + 1 :]
                break
        else:
            return None
    if candidate.startswith("../") or candidate in ("..", "."):
        return None
    return candidate if candidate in manifest_paths else None


def recorded_src_root(synctex_gz: Path, root_tex: str) -> str | None:
    """Absolute source directory the build recorded in its ``.synctex.gz``, or None.

    SyncTeX stores the absolute path of every input as TeX saw it (``<scratch>/src/./main.tex``).
    The root file is always the first input, so stripping ``root_tex`` from it yields the
    snapshot root the build ran in, even when the jobs directory has moved since. Only the
    preamble (up to ``Content:``) is read, with a hard cap on decompressed bytes.
    """
    suffix = "/" + root_tex
    read = 0
    try:
        with gzip.open(synctex_gz, "rb") as handle:
            while read < PREAMBLE_LIMIT:
                raw = handle.readline(64 * 1024)
                if not raw:
                    break
                read += len(raw)
                line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
                if line.startswith("Content:"):
                    break
                if not line.startswith("Input:"):
                    continue
                name = line.split(":", 2)[2] if line.count(":") >= 2 else ""
                if not name.startswith("/"):
                    continue
                normalized = posixpath.normpath(name)
                if normalized.endswith(suffix):
                    return normalized[: -len(suffix)] or "/"
    except (OSError, EOFError, UnicodeError):
        return None
    return None
