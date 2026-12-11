"""file list / read / write / mkdir / rename / delete / upload."""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Annotated, Literal

import typer

from ..exit_codes import CliError, ExitCode, usage_error
from ..options import ProjectOpt, YesOpt
from ..output import table
from ..state import State, command, confirm

app = typer.Typer(help="Read and change project files (relative paths only).", no_args_is_help=True)

PathOpt = Annotated[str, typer.Option("--path", help="Project-relative path, '/'-separated.")]
MAX_WALK = 5000


@command(app, "list", help="List one directory level (or --recursive).")
def list_files(
    st: State,
    project: ProjectOpt = None,
    path: Annotated[str, typer.Option("--path", help="Directory to list (default: root).")] = "",
    recursive: Annotated[
        bool, typer.Option("--recursive", "-r", help="Walk subdirectories.")
    ] = False,
    all_: Annotated[
        bool, typer.Option("--all", help="Include LaTeX auxiliary files (.aux, .log, ...).")
    ] = False,
) -> None:
    p = st.project(project)
    client = st.client()
    items = []
    queue = [path]
    while queue:
        parent = queue.pop(0)
        for entry in client.iter_files(p.id, parent, include_aux=all_):
            items.append(entry)
            if recursive and entry.kind == "dir":
                queue.append(entry.path)
            if len(items) >= MAX_WALK:
                raise CliError(
                    f"more than {MAX_WALK} entries; list a subdirectory instead",
                    ExitCode.FAILURE,
                    code="TOO_MANY_ENTRIES",
                )

    def render(c) -> None:  # noqa: ANN001
        if not items:
            c.print("(empty)")
            return
        c.print(
            table(
                ["TYPE", "SIZE", "MODIFIED", "PATH"],
                [
                    [
                        e.kind,
                        "" if e.size is None else e.size,
                        e.modified_at.isoformat(),
                        e.path + ("/" if e.kind == "dir" else ""),
                    ]
                    for e in items
                ],
            )
        )

    st.emit({"parent": path, "items": items}, render)


@command(app, "read", help="Print a text file (raw text; --json gives text, hash, eol, bom).")
def read(st: State, path: PathOpt, project: ProjectOpt = None) -> None:
    p = st.project(project)
    doc = st.client().get_document(p.id, path)
    if st.json:
        st.emit(doc)
        return
    typer.echo(doc.text, nl=False)
    st.note(f"diskHash: {doc.disk_hash}")


def _read_input(source: Path | None) -> str:
    try:
        if source is None or str(source) == "-":
            if source is None and sys.stdin.isatty():
                raise usage_error("no input: pass --from PATH or pipe the content on stdin")
            raw = sys.stdin.buffer.read()
        else:
            raw = source.read_bytes()
    except FileNotFoundError:
        raise usage_error(f"input file {source} does not exist") from None
    except OSError as exc:
        raise usage_error(f"cannot read {source}: {exc.strerror}") from None
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        raise usage_error("input is not valid UTF-8 text") from None


@command(
    app, "write", help="Write a text file with compare-and-swap (--if-match HASH or --create)."
)
def write(
    st: State,
    path: PathOpt,
    project: ProjectOpt = None,
    source: Annotated[
        Path | None, typer.Option("--from", help="Read content from PATH ('-' or omit: stdin).")
    ] = None,
    if_match: Annotated[
        str | None,
        typer.Option("--if-match", help="Overwrite only if the file still has this diskHash."),
    ] = None,
    create: Annotated[
        bool, typer.Option("--create", help="Create a new file; fail if it already exists.")
    ] = False,
    eol: Annotated[
        Literal["LF", "CRLF"] | None,
        typer.Option("--eol", help="Line endings to store (default: keep the file's style)."),
    ] = None,
) -> None:
    """Never overwrites blindly: a stale --if-match fails with exit code 5 and prints the
    current hash; nothing is applied automatically."""
    if bool(if_match) == create:
        raise usage_error(
            "give exactly one of --if-match HASH (overwrite) or --create (new file)",
            hint="get the hash with `latexws file read --json`",
        )
    text = _read_input(source)
    bom = None
    if text.startswith("﻿"):
        text, bom = text[1:], True
    new_eol = eol
    if "\r\n" in text:
        if eol is None and "\n" not in text.replace("\r\n", ""):
            new_eol = "CRLF"
        text = text.replace("\r\n", "\n")
    p = st.project(project)
    result = st.client().put_document(
        p.id, path, text, if_match=if_match, create=create, eol=new_eol, bom=bom
    )
    verb = "Created" if result.created else "Wrote"
    st.done(result, f"{verb} {result.path} (diskHash {result.disk_hash}).")


@command(app, "mkdir", help="Create a directory.")
def mkdir(st: State, path: PathOpt, project: ProjectOpt = None) -> None:
    p = st.project(project)
    entry = st.client().create_directory(p.id, path)
    st.done(entry, f"Created directory {entry.path}/")


@command(app, "upload", help="Upload a binary asset (image, PDF, ...); never overwrites.")
def upload(
    st: State,
    path: PathOpt,
    source: Annotated[Path, typer.Option("--from", exists=True, dir_okay=False, readable=True)],
    project: ProjectOpt = None,
) -> None:
    p = st.project(project)
    entry = st.client().upload_asset(p.id, path, source)
    st.done(entry, f"Uploaded {entry.path} ({entry.size} bytes).")


@command(app, "rename", help="Rename or move a file or directory (never overwrites).")
def rename(
    st: State,
    source: Annotated[str, typer.Option("--from", help="Current path.")],
    to: Annotated[str, typer.Option("--to", help="New path.")],
    project: ProjectOpt = None,
    expected_hash: Annotated[
        str | None,
        typer.Option("--expected-hash", help="File diskHash or directory manifest hash."),
    ] = None,
) -> None:
    p = st.project(project)
    client = st.client()
    manifest = client.get_file_manifest(p.id, source)
    current = expected_hash or manifest.hash
    entry = (
        client.rename_file(p.id, source, to, manifest_hash=current)
        if manifest.kind == "dir"
        else client.rename_file(p.id, source, to, base_hash=current)
    )
    st.done(entry, f"Renamed {source} -> {entry.path}")


@command(app, "delete", help="Delete a file or a directory tree (asks for confirmation).")
def delete(
    st: State,
    path: PathOpt,
    project: ProjectOpt = None,
    expected_hash: Annotated[
        str | None,
        typer.Option("--expected-hash", help="File diskHash or directory manifest hash."),
    ] = None,
    yes: YesOpt = False,
) -> int | None:
    p = st.project(project)
    client = st.client()
    manifest = client.get_file_manifest(p.id, path)
    what = f"directory {path}/ ({manifest.entry_count} entries)" if manifest.kind == "dir" else path
    if not confirm(st, f"Delete {what} from project {p.display_name!r}?", yes=yes):
        st.note("cancelled")
        return int(ExitCode.FAILURE)
    client.delete_file(p.id, path, expected_hash=expected_hash or manifest.hash, confirm=True)
    st.done({"deleted": path}, f"Deleted {path}")
    return None
