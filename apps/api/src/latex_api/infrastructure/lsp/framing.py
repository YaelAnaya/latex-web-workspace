"""LSP base protocol framing: ``Content-Length`` headers (in **bytes**) + UTF-8 JSON body.

Only the headers ``Content-Length`` (required) and ``Content-Type`` (ignored) are accepted.
Bodies larger than ``max_bytes`` are skipped (drained in chunks, never buffered) and reported
as :class:`OversizedMessage`, so a single huge response does not desynchronize the stream.
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

DEFAULT_MAX_MESSAGE_BYTES = 8 * 1024 * 1024
MAX_HEADER_LINE_BYTES = 1024
MAX_HEADER_LINES = 8
# Above this the peer is considered broken: draining would take unreasonably long.
HARD_MAX_MESSAGE_BYTES = 256 * 1024 * 1024
_DRAIN_CHUNK = 64 * 1024


class FramingError(Exception):
    """The byte stream is not valid LSP framing; the connection must be dropped."""


class OversizedMessage(Exception):  # noqa: N818 - signal, not a failure of the stream
    """A message exceeded the size limit and was skipped; the stream is still in sync."""

    def __init__(self, size: int) -> None:
        super().__init__(f"message of {size} bytes exceeds the limit")
        self.size = size


def encode_message(payload: Any, *, max_bytes: int = DEFAULT_MAX_MESSAGE_BYTES) -> bytes:
    """Serialize ``payload`` as one framed message. Raises ``ValueError`` if too large."""
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(body) > max_bytes:
        raise ValueError(f"outgoing message of {len(body)} bytes exceeds the limit")
    return b"Content-Length: %d\r\n\r\n" % len(body) + body


async def _read_header_line(reader: asyncio.StreamReader) -> bytes | None:
    try:
        line = await reader.readuntil(b"\n")
    except asyncio.IncompleteReadError as exc:
        if not exc.partial:
            return None
        raise FramingError("stream ended inside a header") from exc
    except asyncio.LimitOverrunError as exc:
        raise FramingError("header line too long") from exc
    if len(line) > MAX_HEADER_LINE_BYTES:
        raise FramingError("header line too long")
    return line


async def read_message(
    reader: asyncio.StreamReader, *, max_bytes: int = DEFAULT_MAX_MESSAGE_BYTES
) -> Any | None:
    """Read one message and return the decoded JSON value, or ``None`` on clean EOF.

    Raises :class:`FramingError` for malformed framing/JSON and :class:`OversizedMessage`
    when the body was skipped because it exceeded ``max_bytes``.
    """
    length: int | None = None
    lines = 0
    while True:
        line = await _read_header_line(reader)
        if line is None:
            if lines == 0:
                return None
            raise FramingError("stream ended inside a header")
        lines += 1
        if lines > MAX_HEADER_LINES + 1:
            raise FramingError("too many header lines")
        if not line.endswith(b"\r\n"):
            raise FramingError("header lines must end with CRLF")
        text = line[:-2]
        if text == b"":
            if lines == 1:
                raise FramingError("empty header block")
            break
        name, sep, value = text.partition(b":")
        if not sep:
            raise FramingError("malformed header line")
        try:
            key = name.decode("ascii").strip().lower()
            raw_value = value.decode("ascii").strip()
        except UnicodeDecodeError as exc:
            raise FramingError("non-ASCII header") from exc
        if key == "content-length":
            if length is not None or not raw_value.isdigit() or len(raw_value) > 12:
                raise FramingError("invalid Content-Length")
            length = int(raw_value)
        elif key != "content-type":
            raise FramingError("unexpected header")
    if length is None:
        raise FramingError("missing Content-Length")
    if length > max_bytes:
        if length > HARD_MAX_MESSAGE_BYTES:
            raise FramingError("message length beyond hard limit")
        remaining = length
        try:
            while remaining:
                chunk = await reader.readexactly(min(remaining, _DRAIN_CHUNK))
                remaining -= len(chunk)
        except asyncio.IncompleteReadError as exc:
            raise FramingError("stream ended inside a body") from exc
        raise OversizedMessage(length)
    try:
        body = await reader.readexactly(length)
    except asyncio.IncompleteReadError as exc:
        raise FramingError("stream ended inside a body") from exc
    try:
        return json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise FramingError("body is not valid UTF-8 JSON") from exc
