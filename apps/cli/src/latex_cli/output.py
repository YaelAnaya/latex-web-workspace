"""Output helpers: JSON serialisation and Rich consoles."""

from __future__ import annotations

import json
import shutil
import sys
from typing import Any

from pydantic_core import to_jsonable_python
from rich.console import Console
from rich.table import Table
from rich.text import Text


def jsonable(value: Any) -> Any:
    """Plain JSON types; models use their camelCase wire names, datetimes are RFC 3339."""
    return to_jsonable_python(value, by_alias=True)


def dumps(value: Any) -> str:
    return json.dumps(jsonable(value), ensure_ascii=False, separators=(",", ":"))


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
