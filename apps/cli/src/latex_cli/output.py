"""Output helpers: redaction, JSON serialisation and Rich consoles."""

from __future__ import annotations

import json
import re
import shutil
import sys
from typing import Any

from pydantic_core import to_jsonable_python
from rich.console import Console
from rich.table import Table
from rich.text import Text

_TOKEN_RE = re.compile(r"\blwss?_[A-Za-z0-9_-]{16,}")
_BEARER_RE = re.compile(r"(?i)\b(bearer)\s+[A-Za-z0-9._~+/=-]{8,}")


def redact(text: str) -> str:
    """Remove anything that looks like an API token from user-visible text."""
    return _BEARER_RE.sub(r"\1 [redacted]", _TOKEN_RE.sub("[redacted-token]", text))


def jsonable(value: Any) -> Any:
    """Plain JSON types; models use their camelCase wire names, datetimes are RFC 3339."""
    return to_jsonable_python(value, by_alias=True)


def dumps(value: Any, *, redact_secrets: bool = True) -> str:
    text = json.dumps(jsonable(value), ensure_ascii=False, separators=(",", ":"))
    return redact(text) if redact_secrets else text


def make_console(*, stderr: bool, plain: bool) -> Console:
    interactive = (sys.stderr if stderr else sys.stdout).isatty()
    return Console(
        stderr=stderr,
        color_system=None if plain else "auto",
        highlight=False,
        markup=False,
        emoji=False,
        # Keep long paths/ids intact when output is piped.
        width=None if interactive else max(shutil.get_terminal_size((200, 24)).columns, 200),
    )


def table(headers: list[str], rows: list[list[Any]]) -> Table:
    out = Table(show_header=True, header_style="bold", box=None, pad_edge=False)
    for header in headers:
        out.add_column(header, overflow="fold")
    for row in rows:
        out.add_row(*(Text("" if cell is None else str(cell)) for cell in row))
    return out
