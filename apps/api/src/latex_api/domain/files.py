"""Project files and text documents (FR-01, FR-02, TRD §3). Pure: no I/O.

* ``diskHash`` = SHA-256 hex of the exact bytes on disk.
* Text documents are UTF-8 only. A UTF-8 BOM and the line-ending style are detected on read and
  re-applied on write; the editor buffer always uses ``\\n``. Files with mixed line endings (or
  lone ``\\r``) are reported as ``MIXED`` and can only be written with an explicit choice.
* Binary content (NUL bytes) and invalid UTF-8 are refused, never rewritten.
"""

from __future__ import annotations

import codecs
import hashlib
import re
import unicodedata
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import BinaryIO, Protocol

from .auth import Principal, PrincipalKind
from .errors import InvalidInput

MAX_SOURCE_BYTES = 5 * 1024 * 1024
MAX_ASSET_BYTES = 50 * 1024 * 1024
MAX_MANIFEST_ENTRIES = 10_000
UTF8_BOM = b"\xef\xbb\xbf"
SNIFF_BYTES = 4096

# Temporary files created by atomic writes: hidden from listings and ignored by the watcher.
TEMP_PREFIX = ".~lws-"
_TEMP_RE = re.compile(r"^\.~lws-[0-9a-f]{16}\.tmp$")


class Eol(StrEnum):
    LF = "LF"
    CRLF = "CRLF"
    MIXED = "MIXED"


class FileKind(StrEnum):
    FILE = "file"
    DIR = "dir"
    ASSET = "asset"


class ChangeOrigin(StrEnum):
    UI = "ui"
    CLI = "cli"
    MCP = "mcp"
    EXTERNAL = "external"


def origin_for(principal: Principal) -> ChangeOrigin:
    return {
        PrincipalKind.BROWSER: ChangeOrigin.UI,
        PrincipalKind.CLI: ChangeOrigin.CLI,
        PrincipalKind.MCP: ChangeOrigin.MCP,
    }[principal.kind]


class UnsupportedEncoding(InvalidInput):
    default_code = "UNSUPPORTED_ENCODING"


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


_HASH_RE = re.compile(r"^[0-9a-f]{64}$")


def is_sha256_hex(value: str) -> bool:
    return bool(_HASH_RE.match(value))


# --- text decoding / encoding ----------------------------------------------------


@dataclass(frozen=True, slots=True)
class DecodedText:
    text: str  # always "\n"-separated
    eol: Eol
    bom: bool


def detect_eol(raw: str) -> Eol:
    crlf = raw.count("\r\n")
    lone_cr = raw.count("\r") - crlf
    lone_lf = raw.count("\n") - crlf
    if lone_cr or (crlf and lone_lf):
        return Eol.MIXED
    return Eol.CRLF if crlf else Eol.LF


def decode_text(data: bytes) -> DecodedText:
    """Decode exact disk bytes into an editor buffer, or raise :class:`UnsupportedEncoding`."""
    bom = data.startswith(UTF8_BOM)
    body = data[len(UTF8_BOM) :] if bom else data
    if b"\x00" in body:
        raise UnsupportedEncoding("The file looks binary; it cannot be opened as text")
    try:
        raw = body.decode("utf-8", errors="strict")
    except UnicodeDecodeError as exc:
        raise UnsupportedEncoding("The file is not valid UTF-8; it will not be rewritten") from exc
    eol = detect_eol(raw)
    return DecodedText(raw.replace("\r\n", "\n").replace("\r", "\n"), eol, bom)


def encode_text(text: str, eol: Eol, bom: bool) -> bytes:
    """Editor buffer → disk bytes with the chosen line ending and optional BOM."""
    if eol is Eol.MIXED:
        raise InvalidInput(
            "Mixed line endings cannot be written; choose LF or CRLF", code="EOL_CHOICE_REQUIRED"
        )
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    if "\x00" in normalized:
        raise InvalidInput("Text must not contain NUL characters", code="TEXT_INVALID")
    if eol is Eol.CRLF:
        normalized = normalized.replace("\n", "\r\n")
    try:
        data = normalized.encode("utf-8")
    except UnicodeEncodeError as exc:  # lone surrogates
        raise InvalidInput("Text is not valid Unicode", code="TEXT_INVALID") from exc
    return UTF8_BOM + data if bom else data


def looks_textual(prefix: bytes) -> bool:
    """Heuristic on the first bytes of a file: UTF-8 without NUL."""
    if prefix.startswith(UTF8_BOM):
        prefix = prefix[len(UTF8_BOM) :]
    if b"\x00" in prefix:
        return False
    try:
        codecs.getincrementaldecoder("utf-8")().decode(prefix, final=False)
    except UnicodeDecodeError:
        return False
    return True


# --- classification ---------------------------------------------------------------

TEXT_EXTENSIONS = frozenset(
    {
        ".tex", ".ltx", ".bib", ".sty", ".cls", ".bst", ".bbx", ".cbx", ".lbx", ".dbx",
        ".dtx", ".ins", ".cfg", ".def", ".clo", ".fd", ".ist", ".tikz", ".pgf", ".txt",
        ".md", ".csv", ".tsv", ".dat", ".json", ".yaml", ".yml", ".xml", ".lua", ".py",
        ".r", ".m", ".mk", ".ini", ".toml", ".bibtex",
    }
)  # fmt: skip
ASSET_EXTENSIONS = frozenset(
    {
        ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tif", ".tiff", ".svg", ".pdf",
        ".eps", ".ps", ".ttf", ".otf", ".woff", ".woff2", ".pfb", ".afm",
    }
)  # fmt: skip
AUX_SUFFIXES = (
    ".aux", ".log", ".out", ".toc", ".lof", ".lot", ".fls", ".fdb_latexmk", ".synctex.gz",
    ".synctex", ".synctex(busy)", ".bbl", ".blg", ".bcf", ".run.xml", ".nav", ".snm", ".vrb",
    ".xdv", ".dvi", ".idx", ".ind", ".ilg", ".glo", ".gls", ".glg", ".acn", ".acr", ".alg",
    ".thm", ".loa", ".lol", ".brf", ".nlo", ".nls", ".xref", ".auxlock",
)  # fmt: skip

# Served inline by GET assets. Everything else (SVG included: it can carry script) is sent as
# an attachment with application/octet-stream.
INLINE_MEDIA_TYPES: Mapping[str, str] = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".pdf": "application/pdf",
}


def _suffix(name: str) -> str:
    dot = name.rfind(".")
    return name[dot:].casefold() if dot > 0 else ""


def classify(name: str) -> tuple[FileKind, bool | None]:
    """``(kind, textual)`` from the name alone; ``textual`` is ``None`` when unknown."""
    suffix = _suffix(name)
    if suffix in TEXT_EXTENSIONS:
        return FileKind.FILE, True
    if suffix in ASSET_EXTENSIONS:
        return FileKind.ASSET, False
    return FileKind.FILE, None


def is_aux_output(name: str) -> bool:
    folded = name.casefold()
    return folded.endswith(AUX_SUFFIXES)


def is_temp_name(name: str) -> bool:
    return bool(_TEMP_RE.match(name))


def asset_media_type(name: str) -> tuple[str, bool]:
    """``(content type, inline)``; unknown types are downloaded, never rendered."""
    media = INLINE_MEDIA_TYPES.get(_suffix(name))
    if media is None:
        return "application/octet-stream", False
    return media, True


_DIGITS = re.compile(r"(\d+)")


def natural_key(name: str) -> tuple[tuple[str | int, ...], str]:
    """Case-insensitive natural order (``ch2`` < ``ch10``), name as the tie breaker."""
    folded = unicodedata.normalize("NFC", name).casefold()
    parts = _DIGITS.split(folded)
    key = tuple(int(p) if i % 2 else p for i, p in enumerate(parts))
    return key, name


def is_within(path: str, ancestor: str) -> bool:
    """True if ``path`` equals ``ancestor`` or lies below it (``""`` is the project root)."""
    return ancestor == "" or path == ancestor or path.startswith(ancestor + "/")


def path_key(path: str) -> str:
    """Comparison key tolerant to case/normalization (conservative for dirty checks)."""
    return unicodedata.normalize("NFC", path).casefold()


# --- manifests ----------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class ManifestEntry:
    path: str  # relative to the manifest root ("" = the root itself)
    kind: str  # "file" | "dir" | "symlink" | "other"
    sha256: str | None = None


def manifest_hash(entries: Iterable[ManifestEntry]) -> str:
    """Order-independent digest of a directory tree (paths, kinds and file hashes)."""
    digest = hashlib.sha256(b"latexws-manifest-v1\n")
    for e in sorted(entries, key=lambda e: e.path.encode("utf-8", "surrogateescape")):
        digest.update(e.kind.encode("ascii"))
        digest.update(b"\0")
        digest.update(e.path.encode("utf-8", "surrogateescape"))
        digest.update(b"\0")
        digest.update((e.sha256 or "-").encode("ascii"))
        digest.update(b"\n")
    return digest.hexdigest()


# --- ports -------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class NodeInfo:
    name: str
    path: str
    kind: FileKind  # FILE or ASSET for regular files, DIR for directories
    size: int | None
    modified_at: datetime
    textual: bool | None


@dataclass(frozen=True, slots=True)
class TreeNode:
    """Watcher snapshot entry: a directory, or a regular file with its hash."""

    is_dir: bool
    sha256: str | None = None


class ProjectFilesystem(Protocol):
    """Descriptor-based, symlink-free access to files below a project root.

    ``root`` is the project's ``root_relative_path`` (relative to the workspace), ``path``
    is relative to the project root. Missing files return ``None`` where documented.
    """

    def normalize(self, path: str, *, allow_empty: bool = False) -> str: ...
    def list_dir(self, root: str, path: str) -> list[NodeInfo]: ...
    def stat(self, root: str, path: str) -> NodeInfo | None: ...
    def read_file(self, root: str, path: str, *, max_bytes: int) -> bytes | None: ...
    def hash_file(self, root: str, path: str) -> str | None: ...
    def replace_file(self, root: str, path: str, data: bytes, *, expected_hash: str) -> None: ...
    def create_file(self, root: str, path: str, data: bytes) -> None: ...
    def create_file_from_stream(
        self, root: str, path: str, stream: BinaryIO, *, max_bytes: int
    ) -> tuple[str, int]: ...
    def make_dir(self, root: str, path: str) -> None: ...
    def rename(self, root: str, source: str, target: str) -> None: ...
    def delete(self, root: str, path: str) -> None: ...
    def manifest(self, root: str, path: str, *, max_entries: int) -> list[ManifestEntry]: ...


class ChangeTracker(Protocol):
    """Told about our own writes so the watcher does not re-announce them (dedupe)."""

    def note_written(self, project_id: str, path: str, sha256: str) -> None: ...
    def note_dir_created(self, project_id: str, path: str) -> None: ...
    def note_deleted(self, project_id: str, path: str) -> None: ...
    def note_renamed(self, project_id: str, source: str, target: str) -> None: ...
    def activate(self, project_id: str) -> None: ...
