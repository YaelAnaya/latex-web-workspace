"""stdout protection for the stdio transport.

JSON-RPC owns stdout. Before serving, the real stdout descriptor is duplicated for the
protocol writer and descriptor 1 (plus ``sys.stdout``) is pointed at stderr, so a stray
``print()``, a native library or a child process that writes to "stdout" lands on stderr and
can never corrupt the stream. On exit anything still buffered in the original ``sys.stdout``
is flushed to stderr *before* descriptor 1 is restored (the SDK alone would flush it onto the
wire after restoring). The transport itself is the SDK's ``stdio_server`` fed with the private
writer.
"""

from __future__ import annotations

import contextlib
import io
import os
import sys
from collections.abc import Iterator

import anyio


@contextlib.contextmanager
def protected_stdout() -> Iterator[anyio.AsyncFile[str]]:
    original = sys.stdout
    with contextlib.suppress(Exception):
        original.flush()
    wire_fd = os.dup(1)
    wire = io.TextIOWrapper(
        os.fdopen(wire_fd, "wb", buffering=0, closefd=False),
        encoding="utf-8",
        newline="\n",
        write_through=True,
    )
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    try:
        yield anyio.wrap_file(wire)
    finally:
        sys.stdout = original
        # stray buffered text goes to stderr (fd 1 still points there), then the wire returns
        with contextlib.suppress(Exception):
            original.flush()
        with contextlib.suppress(Exception):
            wire.flush()
        os.dup2(wire_fd, 1)
        with contextlib.suppress(Exception):
            wire.detach()
        with contextlib.suppress(OSError):
            os.close(wire_fd)
