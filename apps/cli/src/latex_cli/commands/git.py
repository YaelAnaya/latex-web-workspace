"""git status / diff / log / init / stage / unstage / commit (local repositories, no remotes)."""

from __future__ import annotations

from typing import Annotated

import typer
from latexws_contracts.git import GitStatus

from ..exit_codes import ExitCode, usage_error
from ..options import ProjectOpt
from ..output import table
from ..state import State, command

app = typer.Typer(
    help="Local Git for a project (needs a trusted project; no remotes).", no_args_is_help=True
)

PathsOpt = Annotated[
    list[str],
    typer.Option("--path", help="Project-relative path; repeat for several."),
]


def render_status(status: GitStatus):  # noqa: ANN201
    def render(c) -> None:  # noqa: ANN001
        if not status.repository:
            where = " (an enclosing directory is a repository)" if status.parent_repository else ""
            c.print(f"No Git repository in this project{where}. Run `latexws git init`.")
            return
        head = (status.head or "")[:12] or "no commits yet"
        c.print(f"branch {status.branch or '(detached)'} @ {head}")
        if status.operation:
            c.print(f"operation in progress: {status.operation}")
        if status.blocked_reason:
            c.print(f"blocked: {status.blocked_reason}")
        rows: list[list[object]] = []
        rows += [["staged", ch.kind, ch.path] for ch in status.staged]
        rows += [["unstaged", ch.kind, ch.path] for ch in status.unstaged]
        rows += [["untracked", ch.kind, ch.path] for ch in status.untracked]
        rows += [["conflict", ch.kind, ch.path] for ch in status.conflicted]
        c.print(table(["AREA", "CHANGE", "PATH"], rows) if rows else "clean")
        if status.dirty_paths:
            c.print("unsaved in the editor (not seen by Git): " + ", ".join(status.dirty_paths))

    return render


@command(app, "status", help="Branch, staged, unstaged and untracked changes.")
def status(st: State, project: ProjectOpt = None) -> None:
    p = st.project(project)
    result = st.client().git_status(p.id)
    st.emit(result, render_status(result))


@command(app, "diff", help="Unified diff of one file (--staged for the index).")
def diff(
    st: State,
    path: Annotated[str, typer.Option("--path", help="Project-relative file path.")],
    project: ProjectOpt = None,
    staged: Annotated[bool, typer.Option("--staged", help="Diff the staged version.")] = False,
) -> None:
    p = st.project(project)
    result = st.client().git_diff(p.id, path, staged=staged)
    if st.json:
        st.emit(result)
        return
    if result.binary:
        st.note("binary file: no textual diff")
    typer.echo(result.text, nl=False)  # untrusted file content: never styled or parsed
    if result.truncated:
        st.warn("diff truncated")


@command(app, "log", help="Recent commits.")
def log(
    st: State,
    project: ProjectOpt = None,
    limit: Annotated[int, typer.Option("--limit", min=1, max=200)] = 20,
) -> None:
    p = st.project(project)
    result = st.client().git_log(p.id, limit=limit)

    def render(c) -> None:  # noqa: ANN001
        c.print(
            table(
                ["COMMIT", "DATE", "AUTHOR", "SUBJECT"],
                [
                    [i.short_hash, i.authored_at.isoformat(), i.author_name, i.subject]
                    for i in result.items
                ],
            )
        )

    st.emit(result, render)


@command(app, "init", help="Create a repository in the project root.")
def init(st: State, project: ProjectOpt = None) -> None:
    p = st.project(project)
    result = st.client().git_init(p.id)
    st.done(result, f"Initialised a Git repository (branch {result.branch}).")


@command(app, "stage", help="Stage files for the next commit.")
def stage(st: State, path: PathsOpt, project: ProjectOpt = None) -> None:
    p = st.project(project)
    result = st.client().git_stage(p.id, list(path))
    st.emit(result, render_status(result))


@command(app, "unstage", help="Remove files from the next commit.")
def unstage(st: State, path: PathsOpt, project: ProjectOpt = None) -> None:
    p = st.project(project)
    result = st.client().git_unstage(p.id, list(path))
    st.emit(result, render_status(result))


@command(app, "commit", help="Commit what is staged (fails if the stage changed meanwhile).")
def commit(
    st: State,
    message: Annotated[str, typer.Option("--message", "-m", help="Commit message.")],
    project: ProjectOpt = None,
    status_token: Annotated[
        str | None,
        typer.Option(
            "--status-token",
            help="statusToken of the status you reviewed (default: the current one, "
            "fetched just now; the API still rejects a stage that changes in between).",
        ),
    ] = None,
    author_name: Annotated[str | None, typer.Option("--author-name")] = None,
    author_email: Annotated[str | None, typer.Option("--author-email")] = None,
    remember_identity: Annotated[
        bool, typer.Option("--remember-identity", help="Store the identity app-wide.")
    ] = False,
) -> int | None:
    if bool(author_name) != bool(author_email):
        raise usage_error("--author-name and --author-email go together")
    p = st.project(project)
    client = st.client()
    current = client.git_status(p.id)
    if not current.repository:
        raise usage_error("the project has no Git repository", hint="run `latexws git init`")
    if not current.staged:
        st.err.print("error: nothing staged; use `latexws git stage --path FILE`")
        return int(ExitCode.USAGE)
    token = status_token or current.status_token
    if token is None:
        raise usage_error("no status token available (is the repository blocked?)")
    st.note(f"committing {len(current.staged)} staged change(s) on {current.branch or 'HEAD'}")
    result = client.git_commit(
        p.id,
        message,
        expected_status_token=token,
        identity=(author_name, author_email) if author_name and author_email else None,
        remember_identity=remember_identity,
    )
    summary = result.commit
    st.done(result, f"Committed {summary.short_hash}: {summary.subject}")
    return None
